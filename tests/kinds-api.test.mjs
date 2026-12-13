// Server marking of the other question types (order, match, groups, blanks, number ranges, tap on the picture, open answers).
// Usage: node tests/kinds-api.test.mjs http://127.0.0.1:8787   (same on the Wi-Fi hub and the Worker)
import crypto from 'node:crypto';
const BASE = process.argv[2];
const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
let pass = 0,
  fail = 0;
const ok = (c, n) => {
  c ? pass++ : fail++;
  console.log(c ? 'PASS' : 'FAIL', n);
};
const hw = `kinds-hw-${crypto.randomBytes(3).toString('hex')}`,
  tok = 'd'.repeat(48),
  proof = 'pp';
const students = ['abc234', 'abc235', 'abc236'].map((sid, i) => ({ sid, code: `K7M2P${i}` }));
const call = (method, body, headers = {}, q = '') =>
  fetch(`${BASE}/api/hw/${hw}${q}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
const key = {
  q: [
    { t: 'o', c: [2, 0, 1], d: 'A → B → C' },
    { t: 'm', c: [1, 0], n: 2, d: 'x → 1; y → 2' },
    { t: 'g', c: [0, 1, 0], n: 2, d: 'groups' },
    { t: 'b', d: [['H2O'], ['9.8 ± 0.1']] },
    { t: 't', a: ['9.8 ± 0.1'], d: ['9.8 ± 0.1'] },
    { t: 'h', s: [[50, 50, 10]], d: 'middle' },
    { t: 'u', open: true, d: 'model' },
    { t: 'u', d: '' },
  ],
  e: [],
  pts: { correct: 10, speed: 0, wrong: 0, partial: true },
};
let r = await call('PUT', {
  del: sha(tok),
  due: Date.now() + 3600e3,
  proof: sha(proof),
  n: 8,
  roster: Object.fromEntries(students.map(s => [s.sid, sha(`${hw}:${s.sid}:${s.code}`)])),
  key,
});
ok(r.ok, 'register homework with every new type');
const hand = async (s, a) => (await (await call('POST', { sid: s.sid, code: s.code, a, p: proof })).json()).result;
let res = await hand(students[0], [
  [2, 0, 1],
  [1, 0],
  [0, 1, 0],
  ['h2o', '9,85'],
  '9.75',
  [52, 48],
  'Because of scattering',
  'atoms',
]);
ok(
  res?.r === '111111?-' && res.s === 60 && res.right === 6 && res.asked === 6,
  `all right; open waits (?), cloud not counted: ${res?.r} ${res?.s}`
);
res = await hand(students[1], [[0, 2, 1], [0, 1], [0, 0, 0], ['H2O', '12'], '9.95', [90, 90], '', 'x']);
ok(
  res?.r === '000000--' && res.s === Math.round(10 / 3) + 0 + Math.round(20 / 3) + 5,
  `partial credit, number out of range, missed spot, empty open: ${res?.r} ${res?.s}`
);
res = await hand(students[2], [[0, 0, 0], [5, 5], 'bad', 'x', 7, ['a', 'b'], 'x'.repeat(5000), null]);
ok(res && res.r.slice(0, 6) === '000000' && res.s === 0, `junk answers count as wrong, no crash: ${res?.r} ${res?.s}`);
const pub = await (await call('GET')).json();
ok(
  pub.rows.every(row => !('o' in row) && !('r' in row)),
  'public rows carry no marks or open answers'
);
const full = await (await call('GET', null, { 'x-delete-token': tok })).json();
const first = full.rows.find(row => row.sid === students[0].sid);
ok(
  first?.o?.[6] === 'Because of scattering' &&
    full.rows.find(row => row.sid === students[2].sid)?.o?.[6]?.length === 1000,
  'teacher sees open answers (cut to 1000 characters)'
);
r = await call('PATCH', { mark: { k: first.k, i: 6, ok: true } });
ok(r.status === 403, 'a student cannot mark');
r = await call('PATCH', { mark: { k: first.k, i: 0, ok: true } }, { 'x-delete-token': tok });
ok(
  r.status === 200 &&
    (await call('GET', null, { 'x-delete-token': tok }).then(x => x.json())).rows.find(
      row => row.sid === students[0].sid
    ).s === 60,
  'marking a question that is not an open answer changes nothing'
);
r = await (await call('PATCH', { mark: { k: first.k, i: 6, ok: true } }, { 'x-delete-token': tok })).json();
ok(r.s === 70 && r.r === '1111111-', `teacher marks right: +10 (${r.s} ${r.r})`);
r = await (await call('PATCH', { mark: { k: first.k, i: 6, ok: true } }, { 'x-delete-token': tok })).json();
ok(r.s === 70, 'marking right twice adds only once');
r = await (await call('PATCH', { mark: { k: first.k, i: 6, ok: false } }, { 'x-delete-token': tok })).json();
ok(r.s === 60 && r.r === '1111110-', 'changing to wrong takes the points back');
r = await call('GET', null, {}, '?answers=1');
ok(r.status === 403, 'answers hidden before due');
await call('PATCH', { stop: 1 }, { 'x-delete-token': tok });
const ans = await (await call('GET', null, {}, '?answers=1')).json();
console.log(JSON.stringify(ans).slice(0, 400));
ok(
  ans.answers?.[0]?.d === 'A → B → C' &&
    ans.answers[5].d === 'middle' &&
    !('s' in ans.answers[5]) &&
    !('c' in ans.answers[0]),
  'after closing: answer texts only, no raw keys'
);
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
