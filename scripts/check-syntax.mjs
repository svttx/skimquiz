/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
// Checks every script for syntax errors without running it (works the same on Windows, macOS and Linux): npm run typecheck
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const inDir = (dir, ext) =>
  fs
    .readdirSync(path.join(root, dir))
    .filter(f => f.endsWith(ext))
    .map(f => path.join(dir, f));
const files = [
  ...inDir('public/js', '.js'),
  'public/sw.js',
  'public/qr.js',
  'src/worker.js',
  'lan-hub.mjs',
  ...inDir('scripts', '.mjs'),
];
let bad = 0;
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', path.join(root, file)], { stdio: 'pipe' });
  } catch (error) {
    bad += 1;
    console.error(`${file}\n${String(error.stderr || error.message).trim()}\n`);
  }
}
console.log(bad ? `${bad} of ${files.length} files have errors.` : `All ${files.length} files are valid JavaScript.`);
process.exit(bad ? 1 : 0);
