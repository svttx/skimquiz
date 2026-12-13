import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
const BASE = process.argv[2] || 'http://127.0.0.1:8899';
const WS = BASE.replace(/^http/, 'ws');
const PORT = Number(new URL(BASE).port || (BASE.startsWith('https:') ? 443 : 80));
const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
let pass = 0,
  fail = 0;
const ok = (cond, name) => {
  if (cond) {
    pass++;
    console.log('PASS', name);
  } else {
    fail++;
    console.log('FAIL', name);
  }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
function conn(path) {
  return new Promise(resolve => {
    const ws = new WebSocket(WS + path);
    const msgs = [];
    let closeCode = null,
      opened = false;
    ws.onopen = () => {
      opened = true;
    };
    ws.onmessage = e => msgs.push(JSON.parse(e.data));
    ws.onclose = e => {
      closeCode = e.code;
    };
    ws.onerror = () => {};
    setTimeout(
      () =>
        resolve({
          ws,
          msgs,
          get closeCode() {
            return closeCode;
          },
          get opened() {
            return opened;
          },
        }),
      300
    );
  });
}
const proof = 'joinproofvalue123';
const jh = sha(proof);
// 1 static + mime
let r = await fetch(BASE + '/i18n/ru.json');
ok(
  r.ok && r.headers.get('content-type').startsWith('application/json'),
  'json served with json type (run from other cwd)'
);
ok((r.headers.get('content-security-policy') || '').includes('connect-src'), 'CSP sent on static files');
r = await fetch(BASE + '/%2e%2e/package.json');
ok(r.status === 403 || r.status === 404, 'path traversal blocked');
// 2 host + join proof
const host = await conn(`/room/ABCDE?role=host&token=teacher-token-1&jh=${jh}`);
ok(host.opened, 'host opens room');
const noKey = await conn('/room/ABCDE?role=player&name=Troll');
ok(noKey.msgs[0]?.t === 'denied' && noKey.msgs[0]?.why === 'key', 'player with code only is refused (needs link)');
ok(!host.msgs.some(m => m.t === 'join' && m.name === 'Troll'), 'refused player never reaches teacher screen');
const good = await conn(`/room/ABCDE?role=player&name=Alex&jp=${proof}`);
ok(good.msgs[0]?.t === 'hello', 'player with link joins');
ok(
  host.msgs.some(m => m.t === 'join' && m.name === 'Alex'),
  'teacher sees real player'
);
const hello = good.msgs[0];
// 3 takeover
host.ws.close();
await sleep(300);
const thief = await conn('/room/ABCDE?role=host&token=attacker-token-xyz');
ok(!thief.opened || thief.closeCode !== null, 'other host cannot take room while teacher is offline');
const back = await conn(`/room/ABCDE?role=host&token=teacher-token-1&jh=${jh}`);
ok(back.opened && back.closeCode === null, 'teacher reconnects to own room');
// 4 kick
back.ws.send(JSON.stringify({ kick: hello.id }));
await sleep(300);
ok(
  good.msgs.some(m => m.t === 'denied' && m.why === 'kicked'),
  'kicked player is told'
);
const before = back.msgs.length;
try {
  good.ws.send(JSON.stringify({ type: 'answer', index: 0, optionIndex: 1 }));
} catch {}
await sleep(400);
ok(!back.msgs.slice(before).some(m => m.t === 'p'), 'kicked player can no longer send to the teacher');
const rejoin = await conn(`/room/ABCDE?role=player&name=Alex&jp=${proof}&pid=${hello.id}&rkey=${hello.rkey}`);
ok(rejoin.msgs[0]?.why === 'kicked', 'kicked player cannot rejoin with same identity');
// 5 lock
back.ws.send(JSON.stringify({ lock: true }));
await sleep(200);
const late = await conn(`/room/ABCDE?role=player&name=Late&jp=${proof}`);
ok(late.msgs[0]?.why === 'locked', 'locked room refuses new players');
back.ws.send(JSON.stringify({ lock: false }));
await sleep(200);
const late2 = await conn(`/room/ABCDE?role=player&name=Late&jp=${proof}`);
ok(late2.msgs[0]?.t === 'hello', 'unlocked room accepts again');
// 6 origin
const originStatus = await new Promise(resolve => {
  const req = (BASE.startsWith('https:') ? https : http).request({
    rejectUnauthorized: false,
    host: new URL(BASE).hostname,
    port: PORT,
    path: '/room/ABCDE?role=player&name=x',
    headers: {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
      'Sec-WebSocket-Version': '13',
      Origin: 'https://evil.example',
    },
  });
  req.on('response', res => resolve(res.statusCode));
  req.on('upgrade', () => resolve(101));
  req.end();
});
ok(originStatus === 403, 'websocket from another website refused');
// 7 homework
const tok = 'a'.repeat(48);
const hwproof = 'student-proof';
const due = Date.now() + 3600e3;
const put = (body, id = 'hw-test-001') =>
  fetch(`${BASE}/api/hw/${id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
r = await put({ del: sha(tok), due, practice: false, proof: sha(hwproof), n: 3 });
ok(r.ok, 'teacher registers homework');
r = await put({ del: sha('b'.repeat(48)), due, practice: true });
ok(r.status === 409, 'student cannot re-register homework');
const post = body =>
  fetch(`${BASE}/api/hw/hw-test-001`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
r = await post({ k: 'student-0001', n: 'Outsider', s: 999 });
ok(r.status === 403, 'result without link proof refused');
r = await post({ k: 'student-0001', n: 'Mia', s: 2000, r: '101', p: hwproof });
ok(r.ok, 'student with link submits');
r = await post({ k: 'student-0001', n: 'Mia', s: 9000000, b: 1, p: hwproof });
let g = await (await fetch(`${BASE}/api/hw/hw-test-001`)).json();
ok(g.rows[0].s === 2000, 'score cannot be raised with b:1 in normal homework');
ok(g.rows[0].r === undefined, 'classmates do not see per-question marks');
g = await (await fetch(`${BASE}/api/hw/hw-test-001`, { headers: { 'x-delete-token': tok } })).json();
ok(g.rows[0].r === '101', 'teacher sees per-question marks');
r = await fetch(`${BASE}/api/hw/hw-test-001`, { method: 'DELETE' });
ok(r.status === 403, 'delete without teacher token refused');
r = await fetch(`${BASE}/api/hw/hw-test-001`, {
  method: 'PATCH',
  headers: { 'content-type': 'application/json', 'x-delete-token': tok },
  body: '{"stop":1}',
});
ok(r.ok, 'teacher stops homework');
r = await post({ k: 'student-0002', n: 'Late', s: 100, p: hwproof });
ok(r.status === 200, 'grace period still accepts just after stop');
r = await fetch(`${BASE}/api/hw/hw-test-001`, { method: 'DELETE', headers: { 'x-delete-token': tok } });
ok(r.ok, 'teacher deletes results');
r = await put({ del: sha(tok), due: Date.now() + 30 * 86400e3 }, 'hw-test-002');
ok(r.status === 400, 'due date over 14 days refused');
// 8 shares + reports + admin
r = await fetch(`${BASE}/api/share`, {
  method: 'POST',
  headers: {
    'content-type': 'application/octet-stream',
    'x-share-gallery': Buffer.from(
      JSON.stringify({ title: 'T', key: 'k'.repeat(22), subject: 'math', dl: false })
    ).toString('base64'),
  },
  body: new Uint8Array(100),
});
const share = await r.json();
ok(r.ok && share.id, 'share upload');
g = await (await fetch(`${BASE}/api/gallery`)).json();
ok(
  g.items.some(i => i.id === share.id && i.dl === false),
  'gallery keeps download permission'
);
r = await fetch(`${BASE}/api/gallery/report`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ id: share.id }),
});
ok(r.ok, 'report accepted');
r = await fetch(`${BASE}/api/admin/reported`);
ok(r.status === 403, 'admin list needs token');
r = await fetch(`${BASE}/api/admin/reported`, { headers: { 'x-admin-token': 'adm1n-secret' } });
const rep = await r.json();
ok(r.ok && rep.items[0]?.reports === 1, 'admin sees reported quiz');
r = await fetch(`${BASE}/api/admin/share/${share.id}`, {
  method: 'DELETE',
  headers: { 'x-admin-token': 'adm1n-secret' },
});
ok(r.ok && (await fetch(`${BASE}/api/share/${share.id}`)).status === 404, 'admin removes share');
r = await fetch(`${BASE}/api/ice`);
ok((await r.json()).iceServers.length === 2, 'TURN relay offered when configured');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
