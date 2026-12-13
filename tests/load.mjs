import crypto from 'node:crypto';
const BASE = process.argv[2];
const WS = BASE.replace('http', 'ws');
const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const open = path =>
  new Promise(resolve => {
    const ws = new WebSocket(WS + path);
    const st = { ws, got: 0, hello: null, closed: null };
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.t === 'hello') st.hello = m;
      else st.got++;
    };
    ws.onclose = e => {
      st.closed = e.code;
    };
    ws.onerror = () => {};
    ws.onopen = () => resolve(st);
    setTimeout(() => resolve(st), 5000);
  });
// ---- 1. a full class: 100 players, 20 questions ----
const code = 'L' + crypto.randomBytes(2).toString('hex').toUpperCase().slice(0, 4);
const proof = 'load-proof';
const host = await open(`/room/${code}?role=host&token=load-${crypto.randomUUID()}&jh=${sha(proof)}`);
let fromPlayers = 0;
host.ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.t === 'p') fromPlayers++;
};
const t0 = Date.now();
const players = [];
for (let wave = 0; wave < 4; wave++)
  players.push(
    ...(await Promise.all(
      Array.from({ length: 25 }, (_, i) => open(`/room/${code}?role=player&name=P${wave * 25 + i}&jp=${proof}`))
    ))
  );
await sleep(500); // the welcome message can arrive just after the socket opens
const joined = players.filter(p => p.hello).length;
console.log(`joins: ${joined}/100 in ${Date.now() - t0} ms`);
const extra = await open(`/room/${code}?role=player&name=Extra&jp=${proof}`);
await sleep(300);
console.log(`101st player: ${extra.hello ? 'LET IN (bad)' : 'refused (room full)'}`);
const t1 = Date.now();
for (let q = 0; q < 20; q++) {
  host.ws.send(JSON.stringify({ d: `question-${q}` }));
  await sleep(150);
  for (const p of players) if (p.hello) p.ws.send(JSON.stringify({ type: 'answer', index: q, optionIndex: q % 4 }));
  await sleep(150);
}
await sleep(1500);
const received = players.reduce((n, p) => n + p.got, 0);
console.log(
  `20 questions: players received ${received}/${joined * 20} broadcasts, teacher received ${fromPlayers}/${joined * 20} answers, ${players.filter(p => p.closed !== null).length} players dropped, ${Date.now() - t1} ms`
);
players.forEach(p => p.ws.close());
host.ws.close();
// ---- 2. request flood from one address, while a teacher elsewhere uses the site ----
const N = 3000;
let done = 0,
  throttled = 0,
  errors = 0;
const t2 = Date.now();
const teacherTimes = [];
const teacher = (async () => {
  for (let i = 0; i < 10; i++) {
    const s = Date.now();
    const r = await fetch(`${BASE}/api/health`, { headers: { 'cf-connecting-ip': '203.0.113.9' } });
    teacherTimes.push([r.status, Date.now() - s]);
    await sleep(200);
  }
})();
const worker = async () => {
  while (done < N) {
    done++;
    try {
      const r = await fetch(`${BASE}/api/board/ZZZZZ`, { headers: { 'cf-connecting-ip': '198.51.100.66' } });
      if (r.status === 429) throttled++;
    } catch {
      errors++;
    }
  }
};
await Promise.all([...Array.from({ length: 100 }, worker), teacher]);
const secs = (Date.now() - t2) / 1000;
console.log(
  `flood: ${N} reads in ${secs.toFixed(1)} s (${Math.round(N / secs)}/s), ${throttled} throttled, ${errors} errors`
);
console.log(`teacher during flood: ${teacherTimes.map(([s, ms]) => `${s}/${ms}ms`).join(' ')}`);
console.log(
  `at that rate, the free plan's 100,000 daily requests would last ${Math.round(100000 / (N / secs))} s without a firewall rule`
);
process.exit(0);
