import crypto from 'node:crypto';
const BASE = process.argv[2];
const phase = process.argv[3];
const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
let pass = 0,
  fail = 0;
const ok = (c, n) => {
  c ? pass++ : fail++;
  console.log(c ? 'PASS' : 'FAIL', n);
};
const hw = 'graded-hw-0001',
  tok = 'c'.repeat(48),
  sid = 'abc234',
  code = 'K7M2PX',
  proof = 'pp';
const call = (method, body, headers = {}) =>
  fetch(`${BASE}/api/hw/${hw}${method === 'GET?' ? '?answers=1' : ''}`, {
    method: method.replace('?', ''),
    headers: { 'content-type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
if (phase === '1') {
  let r = await call('PUT', {
    del: sha(tok),
    due: Date.now() + 3600e3,
    proof: sha(proof),
    n: 2,
    roster: { [sid]: sha(`${hw}:${sid}:${code}`) },
    key: {
      q: [
        { t: 'c', c: [0], n: 3 },
        { t: 't', a: ['h2o'], d: ['H2O'] },
      ],
      e: ['Secret explanation text', ''],
      pts: { correct: 10, wrong: 2 },
    },
  });
  ok(r.ok, 'register graded class homework');
  r = await call('POST', { check: 1, sid, code: 'WRONG1', p: proof });
  ok(r.status === 403, 'wrong code refused');
  r = await call('POST', { sid, code, a: [0, 'H2O!'], p: proof });
  const j = await r.json();
  ok(j.result?.s === 20 && j.result.r === '11', 'server marks: 20 points, both right');
  r = await call('POST', { sid, code, a: [0, 'H2O'], p: proof });
  ok(r.status === 409, 'second hand-in refused');
  r = await call('GET?');
  ok(r.status === 403, 'answers hidden before due');
  r = await call('POST', { k: 'anon-device-1', n: 'x', a: [0], p: proof });
  ok(r.status === 403, 'non-class student refused');
}
if (phase === '2') {
  let r = await (await call('GET', null, { 'x-delete-token': tok })).json();
  ok(r.rows?.[0]?.s === 20 && r.rows[0].sid === sid && r.graded, 'results survived a restart');
  r = await call('PATCH', { stop: 1 }, { 'x-delete-token': tok });
  ok(r.ok, 'teacher stops');
  r = await (await call('GET?')).json();
  ok(r.e?.[0] === 'Secret explanation text', 'answers shown after closing');
}
console.log(`${pass} passed, ${fail} failed`);
