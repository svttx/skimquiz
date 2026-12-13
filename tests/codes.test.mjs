/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
// Student codes, version 2: PBKDF2 in the browser, HMAC with DATA_KEY on the server; older homework (plain SHA-256) still works.
// Usage: node tests/codes.test.mjs [BASE]   (any server: Worker or Wi-Fi hub, with or without DATA_KEY)
import crypto from 'node:crypto';

const BASE = process.argv[2] || 'http://127.0.0.1:8899';
const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
// Same as studentCodeKey in public/js/08b-homework.js.
const codeKey = (hw, sid, code) =>
  crypto.pbkdf2Sync(code.toUpperCase(), `skimquiz-code:${hw}:${sid}`, 100000, 32, 'sha256').toString('hex');
let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) {
    pass++;
    console.log('PASS', name);
  } else {
    fail++;
    console.log('FAIL', name);
  }
};
const call = (hw, method, body) =>
  fetch(`${BASE}/api/hw/${hw}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const run = crypto.randomBytes(4).toString('hex');
const tok = crypto.randomBytes(24).toString('hex');
const due = Date.now() + 3600e3;

// New homework (rv: 2)
const hw = `codes-${run}`;
const sid = 'abc234';
const code = 'K7MQ2X';
let r = await call(hw, 'PUT', {
  del: sha(tok),
  due,
  rv: 2,
  roster: { [sid]: codeKey(hw, sid, code), zzz234: codeKey(hw, 'zzz234', 'AAAAAA') },
});
ok(r.ok, 'class homework with PBKDF2 code keys registers');
r = await call(hw, 'POST', { check: 1, sid, code: codeKey(hw, sid, code) });
ok(r.ok, 'right code key accepted');
r = await call(hw, 'POST', { check: 1, sid, code: codeKey(hw, sid, 'WRONG1') });
ok(r.status === 403, 'wrong code key refused');
r = await call(hw, 'POST', { check: 1, sid, code: codeKey(hw, 'zzz234', 'AAAAAA') });
ok(r.status === 403, "another student's code key refused");
r = await call(hw, 'POST', { check: 1, sid, code });
const reply = await r.json().catch(() => ({}));
ok(r.status === 409 && reply.reload === true, 'raw code from an old page asks for a reload (not counted as a guess)');
r = await call(hw, 'POST', { check: 1, sid, code: codeKey(hw, sid, code) });
ok(r.ok, 'still accepted after the old-page attempt');
r = await call(hw, 'POST', { sid, code: codeKey(hw, sid, code), s: 5 });
ok(r.ok, 'hand-in with code key accepted');
r = await fetch(`${BASE}/api/hw/${hw}`, { headers: { 'x-delete-token': tok } });
const board = await r.json();
ok(
  board.rows?.length === 1 && board.rows[0].sid === sid && !JSON.stringify(board).includes(codeKey(hw, sid, code)),
  'one result, and the code key is not echoed back'
);

// Older homework (plain SHA-256 roster) keeps working
const old = `codes-old-${run}`;
r = await call(old, 'PUT', { del: sha(tok), due, roster: { [sid]: sha(`${old}:${sid}:${code}`) } });
ok(r.ok, 'older-style class homework registers');
r = await call(old, 'POST', { check: 1, sid, code });
ok(r.ok, 'older homework: right raw code accepted');
r = await call(old, 'POST', { check: 1, sid, code: 'WRONG1' });
ok(r.status === 403, 'older homework: wrong code refused');

// Bad input
r = await call(`codes-bad-${run}`, 'PUT', { del: sha(tok), due, rv: 2, roster: { [sid]: 'not-a-key' } });
ok(r.status === 400, 'malformed code key refused at registration');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
