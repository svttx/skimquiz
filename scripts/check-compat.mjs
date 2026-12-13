#!/usr/bin/env node
/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
// Checks that every script old phones run (dist/js-es5 from scripts/build.mjs, or dist-compat/ from scripts/build-compat.mjs) is valid ES2015, regular expressions included,
// so it will at least load on old phones (Android 5 / Chrome 51, iOS 10). Usage: node scripts/check-compat.mjs
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const root = path.resolve(import.meta.dirname, '..');
// dist/ (npm run build): the js-es5/ copy plus the files every browser runs. dist-compat/ (npm run build:compat): everything.
const useDist = fs.existsSync(path.join(root, 'dist', 'js-es5')) && !process.argv.includes('--compat');
const dir = path.join(root, useDist ? 'dist' : 'dist-compat');
if (!fs.existsSync(dir)) {
  console.error('Run `npm run build` (or `npm run build:compat`) first.');
  process.exit(1);
}
const jsDir = path.join(dir, useDist ? 'js-es5' : 'js');
const files = [
  ...fs.readdirSync(jsDir).map(f => path.join(jsDir, f)),
  path.join(dir, 'sw.js'),
  path.join(dir, 'qr.js'),
  path.join(dir, 'js', '00-boot.js'),
  path.join(dir, 'js', '00-loader.js'),
].filter((f, i, all) => f.endsWith('.js') && fs.existsSync(f) && all.indexOf(f) === i);
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
let bad = 0;
for (const file of files) {
  try {
    execFileSync(npx, ['--yes', 'acorn@8', '--ecma2015', '--silent', file], {
      stdio: 'pipe',
      shell: process.platform === 'win32',
    });
  } catch (error) {
    bad += 1;
    console.log(
      `NOT ES2015: ${path.relative(root, file)}\n  ${
        String(error.stderr || error.message)
          .trim()
          .split('\n')[0]
      }`
    );
  }
}
const source = files.map(f => fs.readFileSync(f, 'utf8')).join('\n');
for (const api of ['.at(', 'replaceAll(', 'Object.hasOwn', 'structuredClone', 'allSettled', 'findLast'])
  if (source.includes(api)) {
    bad += 1;
    console.log(`Uses a built-in old phones lack and js/00-boot.js does not polyfill: ${api}`);
  }
console.log(bad ? `${bad} problem(s).` : `All ${files.length} files are valid ES2015.`);
process.exit(bad ? 1 : 0);
