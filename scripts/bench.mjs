/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
// Server benchmark for the Wi-Fi hub (lan-hub.mjs): CPU, memory and network data for typical classroom use.
// Usage: npm run bench          (Linux or macOS; starts its own hub on port 8897 with a temporary data folder)
//        node scripts/bench.mjs --json docs/metrics/results.json
// What it measures, on whatever computer runs it:
//   idle         the hub doing nothing
//   page loads   30 phones opening the app at once (compressed), then opening it again (cached: "304 Not Modified")
//   live games   10, 30, 60 and 100 players, 20 questions each, with real message sizes. Worst case: every message goes
//                through the server (in a real class most phones talk to the teacher's device directly and the server only
//                introduces them, so it carries much less)
//   homework     30 students handing in at the same moment
// Network figures are the bytes of the messages and files themselves (TCP/IP headers add a few percent).
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const root = path.resolve(import.meta.dirname, '..');
const PORT = 8897;
const BASE = `http://127.0.0.1:${PORT}`;
const WS = `ws://127.0.0.1:${PORT}`;
const QUESTION_BYTES = 520; // an encrypted question as a live room sends it (measured from the app)
const REVEAL_BYTES = 520; // the right answer and scores after each question
const ANSWER_BYTES = 400; // one player's encrypted answer
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const pad = n => 'x'.repeat(n);

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skimquiz-bench-'));
const hub = spawn(process.execPath, [path.join(root, 'lan-hub.mjs')], {
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: dataDir },
  stdio: 'ignore',
});
const clockTick = (() => {
  try {
    return Number(execFileSync('getconf', ['CLK_TCK']).toString()) || 100;
  } catch {
    return 100;
  }
})();

// CPU time (ms) and resident memory (MB) of the hub process.
function usage() {
  try {
    const stat = fs.readFileSync(`/proc/${hub.pid}/stat`, 'utf8').split(') ')[1].split(' ');
    const rss = Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${hub.pid}/status`, 'utf8'))[1]) / 1024;
    return { cpu: ((Number(stat[11]) + Number(stat[12])) * 1000) / clockTick, rss };
  } catch {
    const [rss, time] = execFileSync('ps', ['-o', 'rss=,time=', '-p', String(hub.pid)])
      .toString()
      .trim()
      .split(/\s+/);
    const parts = time.split(/[:.]/).map(Number);
    const secs = parts.length === 4 ? parts[0] * 60 + parts[1] + parts[2] / 100 : parts.reduce((a, b) => a * 60 + b, 0);
    return { cpu: secs * 1000, rss: Number(rss) / 1024 };
  }
}
async function measure(run) {
  let peak = usage().rss;
  const sampler = setInterval(() => {
    peak = Math.max(peak, usage().rss);
  }, 50);
  const before = usage();
  const t0 = performance.now();
  const extra = (await run()) || {};
  const wall = performance.now() - t0;
  clearInterval(sampler);
  const after = usage();
  return {
    cpuMs: Math.round(after.cpu - before.cpu),
    wallMs: Math.round(wall),
    cpuPercent: +((100 * (after.cpu - before.cpu)) / wall).toFixed(1),
    peakMB: +Math.max(peak, after.rss).toFixed(1),
    ...extra,
  };
}

const open = (url, counters) =>
  new Promise(resolve => {
    const ws = new WebSocket(WS + url);
    const st = { ws, hello: false };
    ws.onmessage = e => {
      counters.down += String(e.data).length;
      if (String(e.data).includes('"hello"')) st.hello = true;
    };
    ws.onopen = () => resolve(st);
    ws.onerror = () => resolve(st);
    setTimeout(() => resolve(st), 5000);
  });

async function liveGame(players, questions = 20) {
  const counters = { down: 0, up: 0 };
  const code = `B${crypto.randomBytes(2).toString('hex').toUpperCase().slice(0, 4)}`;
  const host = await open(`/room/${code}?role=host&token=bench-${crypto.randomUUID()}&jh=${sha('p')}`, counters);
  const list = [];
  for (let i = 0; i < players; i += 25)
    list.push(
      ...(await Promise.all(
        Array.from({ length: Math.min(25, players - i) }, (_, k) =>
          open(`/room/${code}?role=player&name=P${i + k}&jp=p`, counters)
        )
      ))
    );
  await sleep(500);
  const send = (st, text) => {
    st.ws.send(text);
    counters.up += text.length;
  };
  const result = await measure(async () => {
    for (let q = 0; q < questions; q += 1) {
      send(host, JSON.stringify({ d: pad(QUESTION_BYTES) }));
      await sleep(120);
      for (const p of list) send(p, JSON.stringify({ type: 'answer', index: q, d: pad(ANSWER_BYTES - 40) }));
      await sleep(120);
      send(host, JSON.stringify({ d: pad(REVEAL_BYTES) }));
      await sleep(120);
    }
    await sleep(400);
  });
  list.forEach(p => p.ws.close());
  host.ws.close();
  await sleep(300);
  return {
    players,
    questions,
    ...result,
    joined: list.filter(p => p.hello).length,
    networkKB: Math.round((counters.up + counters.down) / 1024),
    perPlayerKB: +((counters.up + counters.down) / 1024 / players).toFixed(1),
    cpuMsPerQuestion: +(result.cpuMs / questions).toFixed(1),
  };
}

const FIRST_LOAD = [
  '/',
  '/styles.css',
  '/js/00-boot.js',
  '/js/00-loader.js',
  '/js/00-i18n.js',
  '/js/01-core.js',
  '/js/08c-board.js',
  '/js/09-events.js',
  '/js/10-packs-init.js',
];
async function pageLoads(phones) {
  const etags = new Map();
  let firstBytes = 0;
  let repeatBytes = 0;
  const first = await measure(async () => {
    await Promise.all(
      Array.from({ length: phones }, async () => {
        for (const file of FIRST_LOAD) {
          const res = await fetch(BASE + file, { headers: { 'accept-encoding': 'gzip' } });
          const body = Buffer.from(await res.arrayBuffer());
          firstBytes += Number(res.headers.get('content-length')) || zlib.gzipSync(body).length; // fetch unzips; content-length is what travelled
          etags.set(file, res.headers.get('etag'));
        }
      })
    );
  });
  const repeat = await measure(async () => {
    await Promise.all(
      Array.from({ length: phones }, async () => {
        for (const file of FIRST_LOAD) {
          const res = await fetch(BASE + file, {
            headers: { 'accept-encoding': 'gzip', 'if-none-match': etags.get(file) || '' },
          });
          repeatBytes += Number(res.headers.get('content-length')) || (await res.arrayBuffer()).byteLength;
        }
      })
    );
  });
  const raw = FIRST_LOAD.reduce((sum, file) => {
    const p = path.join(root, 'public', file === '/' ? 'index.html' : file);
    return sum + (fs.existsSync(p) ? fs.statSync(p).size : 0);
  }, 0);
  return {
    phones,
    first: { ...first, perPhoneKB: +(firstBytes / 1024 / phones).toFixed(1) },
    repeat: { ...repeat, perPhoneKB: +(repeatBytes / 1024 / phones).toFixed(1) },
    uncompressedKB: +(raw / 1024).toFixed(1),
  };
}

async function homework(students) {
  const id = `bench-${Date.now().toString(36)}`;
  const tok = crypto.randomBytes(24).toString('hex');
  await fetch(`${BASE}/api/hw/${id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ del: sha(tok), due: Date.now() + 3600e3, n: 20 }),
  });
  let bytes = 0;
  const result = await measure(async () => {
    await Promise.all(
      Array.from({ length: students }, async (_, i) => {
        const body = JSON.stringify({
          k: `bench-student-${i}-${tok.slice(0, 6)}`,
          n: `Student ${i}`,
          s: 1000 + i,
          r: '10110111011101101101',
        });
        const res = await fetch(`${BASE}/api/hw/${id}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.${i}.1` },
          body,
        });
        bytes += body.length + (await res.text()).length;
      })
    );
  });
  return { students, ...result, networkKB: +(bytes / 1024).toFixed(1) };
}

try {
  for (
    let i = 0;
    i < 50 &&
    !(await fetch(`${BASE}/api/health`)
      .then(r => r.ok)
      .catch(() => false));
    i += 1
  )
    await sleep(100);
  await sleep(1000);
  const idle = await measure(() => sleep(5000));
  const loads = await pageLoads(30);
  const games = [];
  await liveGame(30, 5); // warm-up: the first run also pays for JavaScript compiling itself
  for (const n of [10, 30, 60, 100]) {
    // CPU time is counted in 10 ms steps, so each size runs three times and the middle result is kept.
    const runs = [];
    for (let r = 0; r < 3; r += 1) runs.push(await liveGame(n));
    runs.sort((a, b) => a.cpuMs - b.cpuMs);
    games.push(runs[1]);
  }
  const hw = await homework(30);
  const out = {
    machine: `${os.cpus()[0]?.model || 'CPU'} · ${os.cpus().length} cores · Node ${process.version} · ${os.platform()}`,
    date: new Date().toISOString().slice(0, 10),
    idle,
    pageLoads: loads,
    liveGames: games,
    homework: hw,
  };
  console.log(JSON.stringify(out, null, 2));
  const at = process.argv.indexOf('--json');
  if (at > 0 && process.argv[at + 1]) fs.writeFileSync(process.argv[at + 1], `${JSON.stringify(out, null, 2)}\n`);
} finally {
  hub.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
