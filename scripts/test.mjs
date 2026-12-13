// `npm test`: everything that needs only Node, in about a minute, on any computer (also what GitHub runs on every push).
//   1. every file is valid JavaScript, the build works, and the build for old phones still parses
//   2. unit tests (points rules)
//   3. the server tests (security, codes, marking of every question type, two penetration-test rounds), each against a fresh
//      Wi-Fi hub started on a free port with an empty temporary data folder, so one test's rate limits never reach the next.
// The browser tests (tests/*_e2e.py) need Python and Playwright: see tests/README.md.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = [];

function run(name, args, env = {}) {
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env } });
    let out = '';
    child.stdout.on('data', d => {
      out += d;
    });
    child.stderr.on('data', d => {
      out += d;
    });
    child.on('close', code => {
      const failed = code !== 0 || /^FAIL\b/m.test(out) || /\b[1-9]\d* failed\b|BROKEN/.test(out);
      const summary = (out.match(/^.*(passed|safe|refused|OK).*$/gm) || []).pop() || '';
      results.push({ name, ok: !failed });
      console.log(
        `${failed ? 'FAIL' : ' ok '}  ${name}${summary ? `  (${summary.trim().slice(0, 90)})` : ''}  ${((Date.now() - started) / 1000).toFixed(1)}s`
      );
      if (failed)
        console.log(
          out
            .split('\n')
            .filter(l => /FAIL|Error|BROKEN/.test(l))
            .slice(0, 12)
            .map(l => `      ${l}`)
            .join('\n')
        );
      resolve(!failed);
    });
  });
}

const freePort = () =>
  new Promise(resolve => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

async function withHub(fn, { https = false } = {}) {
  const port = await freePort();
  const dir = mkdtempSync(path.join(tmpdir(), 'skimquiz-test-'));
  const hub = spawn(process.execPath, ['lan-hub.mjs', ...(https ? ['--https'] : [])], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: dir,
      TRUST_PROXY: '1',
      ADMIN_TOKEN: 'adm1n-secret',
      TURN_URLS: 'turn:turn.example.com:3478',
      DATA_KEY: 'test-data-key-not-secret',
    },
    stdio: 'ignore',
  });
  const base = `${https ? 'https' : 'http'}://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i += 1) {
    try {
      // the https hub's certificate is self-signed: any answer (even a refused certificate) means it is up
      if (
        https
          ? await fetch(base).then(
              () => true,
              e => e.cause?.code !== 'ECONNREFUSED'
            )
          : (await fetch(base)).ok
      )
        break;
    } catch {
      /* not up yet */
    }
    await new Promise(r => setTimeout(r, 100));
  }
  try {
    return await fn(base);
  } finally {
    hub.kill();
    rmSync(dir, { recursive: true, force: true });
  }
}

await run('syntax of every file', ['scripts/check-syntax.mjs']);
await run('build', ['scripts/build.mjs']);
await run('build parses on old browsers (ES2015)', ['scripts/check-compat.mjs']);
await run('points rules', ['tests/points.test.mjs']);
for (const [name, file, extra] of [
  ['server security', 'tests/security.test.mjs'],
  ['student codes (PBKDF2 + HMAC)', 'tests/codes.test.mjs'],
  ['server marking of every question type', 'tests/kinds-api.test.mjs'],
  ['graded homework', 'tests/graded-api.test.mjs', '1'],
  ['penetration test, round 1', 'tests/pentest_api.mjs'],
  ['penetration test, round 2', 'tests/pentest_round2.mjs'],
])
  await withHub(base => run(name, [file, base, ...(extra ? [extra] : [])]));

// The same security suite again over https (the Wi-Fi hub's --https mode, with its own self-signed certificate).
await withHub(
  base => run('server security over https', ['tests/security.test.mjs', base], { NODE_TLS_REJECT_UNAUTHORIZED: '0' }),
  {
    https: true,
  }
);

const failed = results.filter(r => !r.ok);
console.log(
  `\n${results.length - failed.length} of ${results.length} passed${failed.length ? `; failed: ${failed.map(r => r.name).join(', ')}` : ''}`
);
process.exit(failed.length ? 1 : 0);
