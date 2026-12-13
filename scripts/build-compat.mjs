#!/usr/bin/env node
/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
// Builds an ES2015-compatible, minified copy of public/ in dist-compat/ (for old Android 5+ / Chrome 51+ / iOS 10+ phones)
// using esbuild without bundling (preserving SkimQuiz's classic global script architecture).
// Usage:
//   node scripts/build-compat.mjs           # build dist-compat/
//   node scripts/build-compat.mjs --deploy  # build dist-compat/ and run wrangler deploy --assets=dist-compat
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const srcDir = path.join(root, 'public');
const outDir = path.join(root, 'dist-compat');
const doDeploy = process.argv.includes('--deploy');

fs.rmSync(outDir, { recursive: true, force: true });
fs.cpSync(srcDir, outDir, { recursive: true });

const jsDir = path.join(outDir, 'js');
// Every script the browser runs: js/*.js plus the service worker and the QR encoder at the top level.
const jsFiles = [
  ...fs
    .readdirSync(jsDir)
    .filter(f => f.endsWith('.js'))
    .map(f => path.join(jsDir, f)),
  path.join(outDir, 'sw.js'),
  path.join(outDir, 'qr.js'),
].filter(f => fs.existsSync(f));

const runNpx = args => {
  if (process.platform === 'win32') {
    execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npx', ...args], { cwd: root, stdio: 'inherit' });
  } else {
    execFileSync('npx', args, { cwd: root, stdio: 'inherit' });
  }
};

console.log(`Transpiling ${jsFiles.length} scripts to ES2015 in dist-compat/js ...`);
// One esbuild call per folder keeps each file at its own path. Whitespace and syntax are minified but names are NOT: converting to
// ES2015 adds helper functions (__async, __spreadValues...) at the top of each file, and the classic scripts share one global scope,
// so renamed helpers (v, g, k...) would overwrite each other between files. Built-ins such as Object.entries are polyfilled in js/00-boot.js.
const byDir = new Map();
for (const file of jsFiles) byDir.set(path.dirname(file), [...(byDir.get(path.dirname(file)) || []), file]);
for (const [dir, files] of byDir)
  runNpx([
    '--yes',
    'esbuild',
    ...files,
    '--target=es2015',
    '--minify-whitespace',
    '--minify-syntax',
    '--legal-comments=none',
    '--log-level=warning',
    '--outdir=' + dir,
    '--allow-overwrite',
  ]);

// js/00-loader.js asks old browsers for /js-es5/: here every copy is already ES2015, so it is the same files.
fs.cpSync(jsDir, path.join(outDir, 'js-es5'), { recursive: true });
console.log('Done! ES2015-compatible site ready in dist-compat/.');

if (doDeploy) {
  console.log('Deploying dist-compat/ to Cloudflare Workers...');
  runNpx(['wrangler', 'deploy', '--assets=dist-compat']);
}
