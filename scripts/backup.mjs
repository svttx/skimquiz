#!/usr/bin/env node
/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
// Full backup of a self-hosted SkimQuiz (lan-hub.mjs): saved results (boards.enc or boards.json), their automatic snapshots and the
// shared quizzes, as one .tar.gz in DATA_DIR/backups. The results file stays encrypted with DATA_KEY: keep that key somewhere else.
// Usage: node scripts/backup.mjs        (DATA_DIR=/path/to/data node scripts/backup.mjs for another folder)
// Restore: stop the hub, then  tar -xzf skimquiz-full-....tar.gz -C <DATA_DIR>  and start it again.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const dataDir = path.resolve(process.env.DATA_DIR || root);
const parts = ['boards.enc', 'boards.json', 'shares', path.join('backups')].filter(name =>
  fs.existsSync(path.join(dataDir, name))
);
if (!parts.length) {
  console.log(`Nothing to back up in ${dataDir} yet (no results or shared quizzes).`);
  process.exit(0);
}
const outDir = path.join(dataDir, 'backups');
fs.mkdirSync(outDir, { recursive: true });
const name = `skimquiz-full-${new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16)}.tar.gz`;
try {
  // `tar` ships with Linux, macOS and Windows 10+. Earlier full archives are left out so backups do not nest.
  execFileSync('tar', ['-czf', path.join(outDir, name), '--exclude=backups/skimquiz-full-*', '-C', dataDir, ...parts], {
    stdio: 'inherit',
  });
} catch (error) {
  console.error(`Backup failed: ${error.message}. Is the "tar" command available?`);
  process.exit(1);
}
console.log(
  `Backup written: ${path.join(outDir, name)} (${(fs.statSync(path.join(outDir, name)).size / 1024).toFixed(0)} KB)`
);
