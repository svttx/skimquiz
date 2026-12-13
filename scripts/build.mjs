#!/usr/bin/env node
/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
// Builds dist/, the folder that gets deployed: a copy of public/ with
//   js/      every script minified by esbuild (for modern browsers),
//   js-es5/  the same scripts converted to ES2015 and minified (for old phones: Android 5+ / Chrome 51+, iOS 10+),
//   sw.js and qr.js converted to ES2015 (one copy works everywhere).
// js/00-loader.js picks js/ or js-es5/ in each browser, so one deploy serves everyone.
// Classic scripts stay classic: names are never minified, because the files share one global scope (renamed helpers such as
// __async would overwrite each other between files). Minifying is for speed; it is not a security measure.
// The /*! ... */ copyright line at the top of each file is kept in the output (--legal-comments=inline): the licence requires it.
// Usage: node scripts/build.mjs
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const src = path.join(root, 'public');
const out = path.join(root, 'dist');
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(src, out, { recursive: true });
fs.cpSync(path.join(src, 'js'), path.join(out, 'js-es5'), { recursive: true });

const run = args => {
  if (process.platform === 'win32')
    execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npx', ...args], { cwd: root, stdio: 'inherit' });
  else execFileSync('npx', args, { cwd: root, stdio: 'inherit' });
};
const common = [
  '--minify-whitespace',
  '--minify-syntax',
  '--legal-comments=inline',
  '--log-level=warning',
  '--allow-overwrite',
];
const list = (dir, ext) =>
  fs
    .readdirSync(dir)
    .filter(f => f.endsWith(ext))
    .map(f => path.join(dir, f));

// The app's scripts share one global scope (classic <script> tags): two files declaring the same top-level name stop the second
// file from loading at all. Refuse to build when that happens.
{
  const seen = new Map();
  const clashes = [];
  for (const file of list(path.join(root, 'public', 'js'), '.js')) {
    for (const match of fs
      .readFileSync(file, 'utf8')
      .matchAll(/^(?:const|let|var|class|function|async function)\s+([A-Za-z_$][\w$]*)/gm)) {
      const name = match[1];
      if (seen.has(name) && seen.get(name) !== file)
        clashes.push(`${name}: ${path.basename(seen.get(name))} and ${path.basename(file)}`);
      else seen.set(name, file);
    }
  }
  if (clashes.length) {
    console.error(`Two scripts declare the same top-level name:\n  ${clashes.join('\n  ')}`);
    process.exit(1);
  }
}
const size = files => files.reduce((sum, f) => sum + fs.statSync(f).size, 0);

const modern = list(path.join(out, 'js'), '.js');
const old = list(path.join(out, 'js-es5'), '.js');
const css = [...list(out, '.css'), ...list(path.join(out, 'packs'), '.css')];
const before = size([...modern, ...css]);
run([
  '--yes',
  'esbuild@0.25',
  ...modern.filter(f => !/00-(boot|loader)\.js$/.test(f)),
  ...css,
  ...common,
  '--outbase=' + out,
  '--outdir=' + out,
]);
// The boot and loader scripts run first in every browser, so they are converted to ES2015 like the old-phone copy.
run([
  '--yes',
  'esbuild@0.25',
  ...modern.filter(f => /00-(boot|loader)\.js$/.test(f)),
  path.join(out, 'sw.js'),
  path.join(out, 'qr.js'),
  ...common,
  '--target=es2015',
  '--outbase=' + out,
  '--outdir=' + out,
]);
run(['--yes', 'esbuild@0.25', ...old, ...common, '--target=es2015', '--outdir=' + path.join(out, 'js-es5')]);
console.log(
  `Minified ${modern.length + css.length} files: ${(before / 1024).toFixed(0)} KB -> ${(size([...modern, ...css]) / 1024).toFixed(0)} KB. Old-phone copy: ${old.length} scripts in js-es5/. Output in dist/.`
);
