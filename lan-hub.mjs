#!/usr/bin/env node
/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
// SkimQuiz Wi-Fi hub: zero dependencies, no internet needed. Serves ./public and runs the same relay as the Worker.
// Usage: node lan-hub.mjs   (PORT=8787 by default; HOST=0.0.0.0 by default, set HOST=127.0.0.1 to keep it on this computer)
//        node lan-hub.mjs --https   (encrypted: makes its own certificate, or uses HTTPS_CERT / HTTPS_KEY files)
// Works from any folder: public/ and shares/ are found next to this file.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
// --public=dist-compat serves another build (npm run lan:compat); the default is the readable source in public/.
const PUBLIC_ARG = process.argv.find(arg => arg.startsWith('--public='));
const ROOT = path.resolve(HERE, PUBLIC_ARG ? PUBLIC_ARG.slice(9) : 'public');
// Where shared quizzes and saved leaderboards live (mount this as a volume in Docker). Defaults to this folder.
const DATA_DIR = path.resolve(process.env.DATA_DIR || HERE);
// --https (or HTTPS=1): serve over TLS so the browser's own encryption (Web Crypto, the microphone, the phone remote) works
// on Wi-Fi too. HTTPS_CERT and HTTPS_KEY point to your own PEM files; without them the hub makes a self-signed certificate.
const HTTPS_ON =
  process.argv.includes('--https') ||
  /^(1|true|yes)$/i.test(process.env.HTTPS || '') ||
  Boolean(process.env.HTTPS_CERT && process.env.HTTPS_KEY);
// Behind a reverse proxy (Caddy, nginx) every request comes from the proxy; TRUST_PROXY=1 uses the client address it forwards.
const TRUST_PROXY = /^(1|true|yes)$/i.test(process.env.TRUST_PROXY || '');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};
const rooms = new Map();
const ROOMS_MAX = 500;
const ROOM_MIN_MS = 5 * 60 * 1000;
const ROOM_DEFAULT_MS = 6 * 3600 * 1000;
const ROOM_MAX_MS = 3 * 24 * 3600 * 1000;
const ROOM_PLAYERS_MAX = 100;
const JOINS_PER_IP_MIN = 200; // a whole school shares one address; this only stops floods
const PLAYER_MSG_MAX = 600;
const BOARD_KEEP_MS = 7 * 24 * 3600 * 1000;
const BOARDS_MAX = 2000;
const HW_MAX_DUE_MS = 14 * 24 * 3600 * 1000;
const HW_KEEP_AFTER_DUE_MS = 7 * 24 * 3600 * 1000;
const HW_GRACE_MS = 15 * 60 * 1000;
const HW_ROWS_PER_IP = 60;

const sha256 = text => crypto.createHash('sha256').update(String(text)).digest('hex');
const isHex64 = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
const ipOf = req =>
  (TRUST_PROXY && req.headers['x-forwarded-for']
    ? String(req.headers['x-forwarded-for']).split(',')[0].trim()
    : req.socket.remoteAddress) || 'unknown';

// Leaderboards and homework, same rules as the Worker (src/worker.js boardRequest). Kept in memory and saved to DATA_DIR/boards.json
// (AES-256-GCM encrypted with DATA_KEY when that is set) so a restart keeps homework results, settings and answer keys.
const boards = new Map(); // 'room:CODE' | 'hw:ID' -> { rows: [{k, n, s, t, r?, sid?}], until, cfg?, perIp? }
const boardName = value =>
  String(value ?? '')
    .replace(/[<>\u0000-\u001f]/g, '')
    .trim()
    .slice(0, 24) || 'Player';
const boardScore = value => Math.max(0, Math.min(10_000_000, Math.round(Number(value) || 0)));
const boardMarks = value => (typeof value === 'string' && /^[01-]{1,200}$/.test(value) ? value : undefined);
const BOARD_BODY_MAX = 80_000;
const HW_PUT_MAX = 600_000; // characters of a homework registration (the answer key with explanations is the big part)
// Typed answers are compared after this clean-up, on both sides (the teacher's accepted answers and the student's typing), so it
// can only make matching kinder: letter case, extra spaces, quotes, brackets and punctuation do not count; accents are dropped
// (ё = е, é = e); Latin and Cyrillic look-alike letters are the same (a = а, o = о); and Kazakh letters typed on a Russian
// keyboard count (қ = к, ә = а, ү = у, і = и). Numbers stay exact: "3,5" = "3.5", a minus sign before a number is kept, and
// spaces around = + * / ^ < > are ignored. Same function in public/js/01-core.js, src/worker.js and lan-hub.mjs.
const TYPED_LOOKALIKE = {
  a: 'а',
  c: 'с',
  e: 'е',
  o: 'о',
  p: 'р',
  x: 'х',
  y: 'у',
  k: 'к',
  m: 'м',
  h: 'н',
  t: 'т',
  b: 'в',
  i: 'и',
  ә: 'а',
  ғ: 'г',
  қ: 'к',
  ң: 'н',
  ө: 'о',
  ұ: 'у',
  ү: 'у',
  һ: 'х',
  і: 'и',
  ё: 'е',
};
function normText(value) {
  // ≠ (and !=) is kept apart first: NFKD would split it into = and a slash mark that is then dropped, making x ≠ y equal x = y.
  let s = String(value == null ? '' : value)
    .replace(/!=|\u2260/g, '\u0002')
    .normalize('NFKD')
    .toLowerCase();
  s = s.replace(/[̀-̅̇-ͯـً-ْ]/g, '').normalize('NFC'); // accents and Arabic vowel marks; й keeps its breve
  s = s.replace(/(\d)[,.](\d)/g, '$1\u0001$2'); // a decimal comma or point is the same
  // Formula marks are invisible: H_2O, H_{2}O, H₂O and H2O match, so do x^2, x² and x2; ->, <=, >= match →, ≤, ≥.
  s = s
    .replace(/[_^]\{([^{}]{0,20})\}/g, '$1')
    .replace(/_(?=[\da-z+-])/g, '')
    .replace(/\^/g, '')
    .replace(/->/g, '→')
    .replace(/<=/g, '≤')
    .replace(/>=/g, '≥');
  s = s.replace(/["'`´‘’“”«»„‚(){}[\]!?¡¿;:…,.]/g, ' ').replace(/\u0001/g, '.');
  s = s.replace(/[‐‑‒–—―−]/g, '-').replace(/-(?!\d)/g, ' '); // a dash between words is a space; a minus before a number stays
  s = s.replace(/\s*([=+*/^<>×÷→≤≥\u0002])\s*/g, '$1');
  s = Array.from(s, ch => TYPED_LOOKALIKE[ch] || ch).join('');
  return s
    .replace(/\u0002/g, '≠')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

// Class list for one homework: {studentId: SHA-256("homeworkId:studentId:CODE")}. Names never reach the server.
function cleanRoster(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (
    !entries.length ||
    entries.length > 200 ||
    !entries.every(([id, hash]) => /^[a-z0-9]{6}$/.test(id) && isHex64(hash))
  )
    return null;
  return Object.fromEntries(entries);
}

// Answer key for graded homework: q[i] = {t:'c', c:[right option indexes], n: option count} or {t:'t', a:[accepted, normalised], d:[as typed]};
// e = explanations (shown after the due date); pts = the teacher's points rule; pick = the quiz shows a random subset each play.
function cleanAnswerKey(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.q) || !value.q.length || value.q.length > 200)
    return null;
  const q = [];
  for (const item of value.q) {
    const ints = (list, n, hi) =>
      Array.isArray(list) && list.length === n && list.every(v => Number.isInteger(v) && v >= 0 && v < hi);
    const text = (v, max) => String(v ?? '').slice(0, max);
    if (item?.t === 't' && Array.isArray(item.a) && item.a.length && item.a.length <= 10) {
      q.push({
        t: 't',
        a: item.a.map(text => normText(text)).filter(Boolean),
        d: (Array.isArray(item.d) ? item.d : item.a).slice(0, 10).map(text => String(text).slice(0, 160)),
      });
    } else if (
      (item?.t === 'o' || item?.t === 'm') &&
      Array.isArray(item.c) &&
      item.c.length >= 2 &&
      item.c.length <= 12 &&
      ints(item.c, item.c.length, item.t === 'm' ? Math.min(12, Number(item.n) || 0) : item.c.length)
    ) {
      q.push({ t: item.t, c: item.c, n: item.t === 'm' ? Number(item.n) : item.c.length, d: text(item.d, 2000) }); // order / match: positions
    } else if (
      item?.t === 'g' &&
      Array.isArray(item.c) &&
      item.c.length >= 2 &&
      item.c.length <= 30 &&
      Number.isInteger(item.n) &&
      item.n >= 2 &&
      item.n <= 8 &&
      ints(item.c, item.c.length, item.n)
    ) {
      q.push({ t: 'g', c: item.c, n: item.n, d: text(item.d, 2000) }); // groups: group of each item
    } else if (
      item?.t === 'b' &&
      Array.isArray(item.d) &&
      item.d.length >= 1 &&
      item.d.length <= 6 &&
      item.d.every(list => Array.isArray(list) && list.length && list.length <= 10)
    ) {
      const d = item.d.map(list => list.map(v => text(v, 160)));
      q.push({ t: 'b', a: d.map(list => list.map(v => normText(v))), d }); // blanks: accepted answers per blank
    } else if (
      item?.t === 'h' &&
      Array.isArray(item.s) &&
      item.s.length >= 1 &&
      item.s.length <= 5 &&
      item.s.every(s => Array.isArray(s) && s.length === 3 && s.every(v => Number.isFinite(v) && v >= 0 && v <= 100))
    ) {
      q.push({ t: 'h', s: item.s, d: text(item.d, 200) }); // tap on the picture: x, y, radius in %
    } else if (item?.t === 'u') {
      q.push({ t: 'u', open: item.open === true, d: text(item.d, 1000) }); // poll / word cloud / open answer (marked by the teacher)
    } else if (
      item?.t === 'c' &&
      Number.isInteger(item.n) &&
      item.n >= 2 &&
      item.n <= 12 &&
      Array.isArray(item.c) &&
      item.c.length &&
      item.c.every(i => Number.isInteger(i) && i >= 0 && i < item.n)
    ) {
      q.push({ t: 'c', c: [...new Set(item.c)].sort((x, y) => x - y), n: item.n });
    } else return null;
  }
  const p = value.pts || {};
  const int = (v, lo, hi, def) =>
    Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Math.round(Number(v)))) : def;
  return {
    q,
    e: (Array.isArray(value.e) ? value.e : []).slice(0, 200).map(text => String(text ?? '').slice(0, 600)),
    pts: {
      correct: int(p.correct, 0, 10000, 500),
      wrong: int(p.wrong, 0, 10000, 0),
      blank: int(p.blank, 0, 10000, 0),
      partial: p.partial === true,
    },
    pick: value.pick === true,
  };
}

// Marks a graded homework. Same points rule as the app (02c-game.js scoreAnswer) without the speed bonus, because answer times sent
// by a student's device cannot be trusted. answers[i] is null (no answer), an option index, a list of indexes, typed text, or '-'
// (not in this student's random set; only accepted when the quiz picks a random subset).
// "9.8 ± 0.1", "9.8 +- 0.1" or "9.7..9.9" in a teacher's accepted answers: any number in the range is right (same as the app).
const RANGE_NUM = '[-−]?\\d+(?:[.,]\\d+)?';
const toNum = t => Number(String(t).replace('−', '-').replace(',', '.'));
function numberInRange(accepted, typed) {
  const m = String(typed ?? '')
    .trim()
    .match(new RegExp(`^(${RANGE_NUM})\\s*([^\\d]*)$`));
  if (!m) return false;
  const n = toNum(m[1]);
  return (Array.isArray(accepted) ? accepted : []).some(answer => {
    const t = String(answer).trim();
    let r = t.match(new RegExp(`^(${RANGE_NUM})\\s*(?:±|\\+-|\\+/-)\\s*(\\d+(?:[.,]\\d+)?)$`));
    if (r) return Math.abs(n - toNum(r[1])) <= Math.abs(toNum(r[2])) + 1e-9;
    r = t.match(new RegExp(`^(${RANGE_NUM})\\s*\\.\\.\\s*(${RANGE_NUM})$`));
    return (
      Boolean(r) && n >= Math.min(toNum(r[1]), toNum(r[2])) - 1e-9 && n <= Math.max(toNum(r[1]), toNum(r[2])) + 1e-9
    );
  });
}
function gradeAnswers(key, answers) {
  const { pts } = key;
  let total = 0;
  let right = 0;
  let open = null;
  const marks = [];
  key.q.forEach((item, i) => {
    const a = answers[i];
    if (a === '-' && key.pick) {
      marks.push('-');
      return;
    }
    let ok = false;
    let part = 0;
    let answered = false;
    if (item.t === 'u') {
      // No right answer. An open answer waits for the teacher ('?'); polls and word clouds do not count ('-').
      const said = typeof a === 'string' ? a.replace(/\s+/g, ' ').trim().slice(0, 1000) : '';
      if (item.open && said) {
        (open ||= {})[i] = said;
        marks.push('?');
      } else marks.push('-');
      return;
    }
    if (item.t === 't') {
      const typed = typeof a === 'string' ? normText(a) : '';
      answered = Boolean(typed);
      ok = answered && (item.a.some(text => normText(text) === typed) || numberInRange(item.d, a)); // keys saved before the kinder matching still work
    } else if (item.t === 'o' || item.t === 'm' || item.t === 'g') {
      const list =
        Array.isArray(a) &&
        a.length === item.c.length &&
        a.every(v => Number.isInteger(v) && v >= 0 && v < Math.max(item.n, item.c.length)) &&
        (item.t !== 'o' || new Set(a).size === a.length)
          ? a
          : null; // an order uses each item once
      answered = Boolean(list);
      ok = answered && list.every((v, j) => v === item.c[j]);
      if (answered && !ok && pts.partial) part = list.filter((v, j) => v === item.c[j]).length / item.c.length;
    } else if (item.t === 'b') {
      const list = Array.isArray(a) && a.length === item.a.length ? a.map(v => (typeof v === 'string' ? v : '')) : null;
      answered = Boolean(list && list.some(v => v.trim()));
      const hits = answered
        ? list.filter((v, j) => (normText(v) && item.a[j].includes(normText(v))) || numberInRange(item.d[j], v)).length
        : 0;
      ok = answered && hits === item.a.length;
      if (answered && !ok && pts.partial) part = hits / item.a.length;
    } else if (item.t === 'h') {
      const at = Array.isArray(a) && a.length === 2 && a.every(v => Number.isFinite(v)) ? a : null;
      answered = Boolean(at);
      ok = answered && item.s.some(([x, y, r]) => Math.hypot(at[0] - x, at[1] - y) <= r);
    } else if (a != null && a !== '-') {
      const picks = [
        ...new Set((Array.isArray(a) ? a : [a]).filter(n => Number.isInteger(n) && n >= 0 && n < item.n)),
      ].sort((x, y) => x - y);
      answered = picks.length > 0;
      ok = answered && picks.length === item.c.length && picks.every((v, j) => v === item.c[j]);
      if (answered && !ok && pts.partial && item.c.length > 1) {
        const hits = picks.filter(v => item.c.includes(v)).length;
        part = Math.max(0, (hits - (picks.length - hits)) / item.c.length);
      }
    }
    const gained = ok ? pts.correct : part > 0 ? Math.round(pts.correct * part) : answered ? -pts.wrong : -pts.blank;
    total = Math.max(0, total + gained);
    if (ok) right += 1;
    marks.push(ok ? '1' : '0');
  });
  return {
    s: Math.min(10_000_000, total),
    r: marks.join(''),
    right,
    asked: marks.filter(m => m === '0' || m === '1').length,
    total: key.q.length,
    ...(open ? { open } : {}),
  };
}

// Device lock for class-list homework (same as src/worker.js): the student's browser signs a single-use challenge with a key it cannot
// export; the hub keeps the public key and a random tag per student, and flags other browsers for the teacher.
const DEVICE_CHALLENGE_MS = 8 * 3600 * 1000;
const b64url = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const devicePubOk = pub => typeof pub === 'string' && /^[A-Za-z0-9+/_-]{86,90}={0,2}$/.test(pub);
const deviceTag = pub => sha256(`device:${pub}`).slice(0, 6).toUpperCase();
function deviceVerify(pub, sig, text) {
  try {
    const raw = Buffer.from(String(pub).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    if (raw.length !== 65 || raw[0] !== 4) return false;
    const key = crypto.createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x: b64url(raw.subarray(1, 33)), y: b64url(raw.subarray(33)) },
      format: 'jwk',
    });
    return crypto.verify(
      'sha256',
      Buffer.from(text),
      { key, dsaEncoding: 'ieee-p1363' },
      Buffer.from(String(sig).replace(/-/g, '+').replace(/_/g, '/'), 'base64')
    );
  } catch {
    return false;
  }
}
const BOARDS_FILE = path.join(DATA_DIR, process.env.DATA_KEY ? 'boards.enc' : 'boards.json');
const dataKey = process.env.DATA_KEY
  ? crypto.createHash('sha256').update(`skimquiz-data:${process.env.DATA_KEY}`).digest()
  : null;
function sealText(text) {
  if (!dataKey) return Buffer.from(text);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', dataKey, iv);
  return Buffer.concat([iv, cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]);
}
function openText(buf) {
  if (!dataKey) return buf.toString('utf8');
  const decipher = crypto.createDecipheriv('aes-256-gcm', dataKey, buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(buf.length - 16));
  return Buffer.concat([decipher.update(buf.subarray(12, buf.length - 16)), decipher.final()]).toString('utf8');
}
let boardsTimer = null;
function saveBoardsSoon() {
  if (boardsTimer) return;
  boardsTimer = setTimeout(() => {
    boardsTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = `${BOARDS_FILE}.tmp`;
      fs.writeFileSync(tmp, sealText(JSON.stringify([...boards])), { mode: 0o600 });
      fs.renameSync(tmp, BOARDS_FILE);
    } catch (error) {
      console.error('Could not save leaderboards:', error.message);
    }
  }, 2000);
}
// Automatic snapshots of the results file: every BACKUP_EVERY_HOURS (default 6) into DATA_DIR/backups, the newest 28 kept (a week at the
// default). They are as encrypted as the file itself. To roll back: stop the hub, copy a snapshot over boards.enc / boards.json, start it.
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const BACKUP_EVERY_MS = Math.max(1, Number(process.env.BACKUP_EVERY_HOURS) || 6) * 3600 * 1000;
function snapshotBoards() {
  try {
    if (!fs.existsSync(BOARDS_FILE)) return;
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
    fs.copyFileSync(
      BOARDS_FILE,
      path.join(
        BACKUP_DIR,
        `${path.basename(BOARDS_FILE, path.extname(BOARDS_FILE))}-${stamp}${path.extname(BOARDS_FILE)}`
      )
    );
    const old = fs
      .readdirSync(BACKUP_DIR)
      .filter(name => name.startsWith('boards-'))
      .sort()
      .reverse()
      .slice(28);
    for (const name of old) fs.rmSync(path.join(BACKUP_DIR, name), { force: true });
  } catch (error) {
    console.error('Could not snapshot leaderboards:', error.message);
  }
}
setInterval(snapshotBoards, BACKUP_EVERY_MS).unref();
setTimeout(snapshotBoards, 3000).unref(); // one at start, before the day's changes
try {
  for (const [key, board] of JSON.parse(openText(fs.readFileSync(BOARDS_FILE))))
    if (board?.until > Date.now()) boards.set(key, board);
} catch (error) {
  if (error.code !== 'ENOENT') console.error('Could not read saved leaderboards (wrong DATA_KEY?):', error.message);
}
function boardGet(key) {
  const board = boards.get(key);
  if (board && board.until < Date.now()) {
    boards.delete(key);
    saveBoardsSoon();
    return null;
  }
  return board || null;
}
function boardMake(key) {
  let board = boardGet(key);
  if (!board) {
    if (boards.size >= BOARDS_MAX) return null;
    board = { rows: [], until: Date.now() + BOARD_KEEP_MS };
    boards.set(key, board);
  }
  return board;
}
setInterval(() => {
  for (const key of boards.keys()) boardGet(key);
}, 3600 * 1000).unref();
const sendJson = (res, status, body) => {
  if (res.headersSent) return;
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify(body));
};

function readBody(req, max, done) {
  let text = '';
  let over = false;
  req.on('data', chunk => {
    if (over) return;
    text += chunk;
    if (text.length > max) {
      over = true;
      done(null);
      req.destroy();
    }
  });
  req.on('end', () => {
    if (!over) done(text);
  });
}

// Homework writes per network address: 600 a minute, enough for a whole school behind one address at a deadline (the Worker uses its
// HW_RATE binding for the same). Code guessing is stopped per student instead (see the wrong-code limits below).
const hwHits = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [ip, times] of hwHits) if (!times.some(t => now - t < 60000)) hwHits.delete(ip);
}, 60000).unref();
function hwRateOk(req) {
  const ip = ipOf(req);
  const now = Date.now();
  const recent = (hwHits.get(ip) || []).filter(t => now - t < 60000);
  if (recent.length >= 600) return false;
  recent.push(now);
  hwHits.set(ip, recent);
  return true;
}

// Reads per network address: 1,500 a minute, like the Worker's READ_RATE (a whole school behind one address fits).
const readHits = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [ip, times] of readHits) if (!times.some(t => now - t < 60000)) readHits.delete(ip);
}, 60000).unref();
function readRateOk(req) {
  const ip = ipOf(req);
  const now = Date.now();
  const recent = (readHits.get(ip) || []).filter(t => now - t < 60000);
  if (recent.length >= 1500) return false;
  recent.push(now);
  readHits.set(ip, recent);
  return true;
}

function boardApi(req, res, p, url) {
  const room = p.match(/^\/api\/board\/([A-Z0-9]{4,8})$/);
  const hw = p.match(/^\/api\/hw\/([\w-]{4,40})$/);
  if (!room && !hw) return false;
  const key = room ? `room:${room[1]}` : `hw:${hw[1]}`;
  const hwId = hw ? hw[1] : '';
  const board = boardGet(key);
  const cfg = board?.cfg || null;
  const teacher = () => Boolean(cfg && safeEqual(sha256(req.headers['x-delete-token'] || ''), cfg.del));
  if (req.method === 'GET') {
    if (!board && room) sendJson(res, 404, { error: 'No leaderboard' });
    else if (hw && url.searchParams.get('answers') === '1') {
      if (!cfg?.key) sendJson(res, 404, { error: 'This homework is not graded by the server.' });
      else if (Date.now() <= cfg.due && !teacher())
        sendJson(res, 403, { error: 'The answers are shown after the due date.', due: cfg.due });
      else
        sendJson(res, 200, {
          answers: cfg.key.q.map(item =>
            item.t === 't' ? { t: 't', d: item.d } : item.t === 'c' ? { t: 'c', c: item.c } : { t: item.t, d: item.d }
          ),
          e: cfg.key.e || [],
        });
    } else {
      const rows = board?.rows || [];
      const full = hw && teacher();
      sendJson(res, 200, {
        rows: full ? rows : rows.map(({ r, o, ...row }) => row),
        until: board?.until || 0,
        ...(cfg
          ? {
              due: cfg.due,
              practice: cfg.practice,
              n: cfg.n || 0,
              graded: Boolean(cfg.key),
              roster: Boolean(cfg.roster),
              lock: Boolean(cfg.lock),
            }
          : {}),
        ...(full && cfg?.roster
          ? {
              devices: Object.fromEntries(
                Object.entries(board.devices || {}).map(([id, dev]) => [id, { tag: dev.tag, at: dev.at }])
              ),
              flags: board.flags || [],
            }
          : {}),
      });
    }
    return true;
  }
  if (!hw) {
    sendJson(res, 405, { error: 'Method not allowed' });
    return true;
  }
  if (!hwRateOk(req)) {
    sendJson(res, 429, { error: 'Too many requests from this network. Try again in a minute.' });
    return true;
  }
  readBody(req, req.method === 'PUT' ? HW_PUT_MAX : BOARD_BODY_MAX, text => {
    if (text === null) return sendJson(res, 413, { error: 'Too large' });
    let d = {};
    if (text) {
      try {
        d = JSON.parse(text);
      } catch {
        return sendJson(res, 400, { error: 'Bad JSON' });
      }
    }
    if (req.method === 'PUT') {
      const now = Date.now();
      if (!isHex64(d.del) || !Number.isFinite(d.due) || d.due < now - 60000 || d.due > now + HW_MAX_DUE_MS + 3600000)
        return sendJson(res, 400, { error: 'Bad homework details' });
      if (cfg && !safeEqual(d.del, cfg.del))
        return sendJson(res, 409, { error: 'This homework is already registered.' });
      let roster = cleanRoster(d.roster);
      if (d.roster && !roster) return sendJson(res, 400, { error: 'Bad class list' });
      if (roster && d.rv === 2)
        roster = Object.fromEntries(Object.entries(roster).map(([id, ck]) => [id, codeSeal(ck)]));
      const answerKey = cleanAnswerKey(d.key);
      if (d.key && !answerKey) return sendJson(res, 400, { error: 'Bad answer key' });
      const target = boardMake(key);
      if (!target) return sendJson(res, 507, { error: 'The hub is full. Restart it to clear old results.' });
      target.cfg = {
        del: d.del,
        due: Math.round(d.due),
        open: Number.isFinite(d.open) && d.open > now - 86400000 && d.open < d.due - 60000 ? Math.round(d.open) : 0,
        practice: d.practice === true,
        proof: isHex64(d.proof) ? d.proof : '',
        n: Math.max(0, Math.min(200, Number.parseInt(d.n, 10) || 0)),
        ...(roster ? { roster } : {}),
        ...(answerKey ? { key: answerKey } : {}),
        ...(roster && d.lock === true ? { lock: true } : {}),
      };
      target.until = target.cfg.due + HW_KEEP_AFTER_DUE_MS;
      saveBoardsSoon();
      return sendJson(res, 200, { ok: true, until: target.until });
    }
    if (req.method === 'DELETE') {
      if (!cfg)
        return sendJson(res, 403, {
          error: 'This leaderboard has no teacher key; it is deleted automatically when it expires.',
        });
      if (!teacher())
        return sendJson(res, 403, { error: 'Only the teacher who assigned this homework can delete its results.' });
      boards.delete(key);
      saveBoardsSoon();
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'PATCH') {
      if (!teacher()) return sendJson(res, 403, { error: 'Only the teacher who assigned this homework can stop it.' });
      if (d.stop) {
        cfg.due = Math.min(cfg.due, Date.now() - 1); // -1: "stopped" means already past the due time, even within the same millisecond
        saveBoardsSoon();
      }
      // The teacher marks an open answer in graded homework (same as the Worker).
      if (
        d.mark &&
        typeof d.mark.k === 'string' &&
        Number.isInteger(d.mark.i) &&
        cfg.key?.q?.[d.mark.i]?.t === 'u' &&
        cfg.key.q[d.mark.i].open
      ) {
        const row = (board?.rows || []).find(item => item.k === d.mark.k);
        if (!row || typeof row.o?.[d.mark.i] !== 'string' || typeof row.r !== 'string')
          return sendJson(res, 404, { error: 'That answer was not found.' });
        const was = row.r[d.mark.i];
        const now = d.mark.ok ? '1' : '0';
        const points = cfg.key.pts?.correct || 0;
        row.s = Math.max(
          0,
          row.s + (now === '1' && was !== '1' ? points : 0) - (now === '0' && was === '1' ? points : 0)
        );
        row.r = row.r.slice(0, d.mark.i) + now + row.r.slice(d.mark.i + 1);
        board.rows.sort((a, b) => b.s - a.s || String(a.n).localeCompare(String(b.n)));
        saveBoardsSoon();
        return sendJson(res, 200, { ok: true, s: row.s, r: row.r });
      }

      if (typeof d.reset === 'string' && /^[a-z0-9]{6}$/.test(d.reset)) {
        delete (board.devices ||= {})[d.reset];
        delete (board.nonces ||= {})[d.reset];
        board.flags = (board.flags || []).filter(flag => flag.sid !== d.reset && !(flag.sids || []).includes(d.reset));
        saveBoardsSoon();
      }
      return sendJson(res, 200, { ok: true, due: cfg.due });
    }
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
    // Only homework a teacher registered takes results (same as the Worker), so made-up ids cannot fill the hub's memory.
    if (!cfg && !board?.rows.length)
      return sendJson(res, 404, {
        error:
          'This homework is not connected to the server yet. Ask your teacher to open it once while online, then try again.',
        unregistered: true,
      });
    let k = '';
    let sid = '';
    if (cfg?.roster) {
      sid = String(d.sid || '');
      const hash = /^[a-z0-9]{6}$/.test(sid) ? cfg.roster[sid] : '';
      if (!hash) return sendJson(res, 403, { error: 'That name is not on this class list.' });
      // Code guessing: 10 wrong for one student from one network in 15 minutes, or 60 from anywhere in an hour (same as the Worker).
      const now = Date.now();
      board.salt ||= crypto.randomBytes(16).toString('hex');
      const net = sha256(`wrong:${board.salt}:${ipOf(req)}`).slice(0, 12);
      board.wrong ||= {};
      const mine = (board.wrong[sid] || []).filter(w => now - w.t < 3600 * 1000);
      if (mine.filter(w => w.n === net && now - w.t < 15 * 60 * 1000).length >= 10 || mine.length >= 60)
        return sendJson(res, 429, {
          error: 'Too many wrong codes for this name. Wait 15 minutes, or ask your teacher.',
        });
      const given = String(d.code || '');
      if (hash.startsWith('p2')) {
        if (!codeKeyOk(given))
          return sendJson(res, 409, {
            error: 'Reload the page: this homework needs the newest version of SkimQuiz.',
            reload: true,
          });
        if (hash.startsWith('p2k:') && !codePepper)
          return sendJson(res, 500, {
            error: 'The server lost its DATA_KEY secret, so codes cannot be checked. Tell your teacher.',
          });
      }
      const codeOk = hash.startsWith('p2')
        ? safeEqual(codeSeal(given), hash)
        : safeEqual(sha256(`${hwId}:${sid}:${given.toUpperCase()}`), hash);
      if (!codeOk) {
        mine.push({ t: now, n: net });
        board.wrong[sid] = mine.slice(-60);
        if (mine.length === 10) {
          board.flags = [...(board.flags || []), { t: 'guessing', sid, at: now }].slice(-200);
        }
        saveBoardsSoon();
        return sendJson(res, 403, {
          error: 'That code does not match this name. Check the code your teacher gave you.',
        });
      }
      k = `roster-${sid}`;
    } else {
      if (typeof d?.k !== 'string' || !/^[\w-]{8,40}$/.test(d.k)) return sendJson(res, 400, { error: 'Bad id' });
      k = d.k;
    }
    if (cfg) {
      if (Date.now() > cfg.due + HW_GRACE_MS) return sendJson(res, 403, { error: 'This homework is closed.' });
      if (cfg.proof && !safeEqual(sha256(String(d.p || '')), cfg.proof))
        return sendJson(res, 403, { error: 'Open the homework link from your teacher.' });
      if (cfg.open && Date.now() < cfg.open - 60 * 1000)
        return sendJson(res, 403, { error: 'This homework has not opened yet.', opens: cfg.open });
    }
    const existing = board?.rows.find(row => row.k === k);
    // Sealed progress during a run (same as the Worker): the hub stores it but cannot read it; deleted at hand-in.
    if (d.op === 'progress' || d.op === 'progress-get') {
      if (!sid || !board) return sendJson(res, 400, { error: 'Progress is kept for class-list homework only.' });
      board.progress ||= {};
      if (existing && !cfg?.practice) {
        delete board.progress[sid];
        return sendJson(res, 200, { ok: true, submitted: true });
      }
      if (d.op === 'progress-get') return sendJson(res, 200, { ok: true, d: board.progress[sid]?.d || null });
      if (typeof d.d !== 'string' || d.d.length > 24000 || !/^[A-Za-z0-9_-]+$/.test(d.d))
        return sendJson(res, 400, { error: 'Bad progress' });
      board.progress[sid] = { d: d.d, t: Date.now() };
      saveBoardsSoon();
      return sendJson(res, 200, { ok: true });
    }
    if (cfg?.lock && sid) {
      board.devices ||= {};
      board.nonces ||= {};
      board.flags ||= [];
      const addFlag = flag => {
        const same = board.flags.find(
          f => f.t === flag.t && f.sid === flag.sid && JSON.stringify(f.sids || []) === JSON.stringify(flag.sids || [])
        );
        if (same) {
          same.at = Date.now();
          same.n = (same.n || 1) + 1;
        } else board.flags.push({ ...flag, at: Date.now() });
        board.flags = board.flags.slice(-200);
        saveBoardsSoon();
      };
      if (d.check) {
        if (!devicePubOk(d.pub))
          return sendJson(res, 400, {
            error: 'This browser cannot lock homework to itself. Update it or use another browser.',
          });
        const mine = board.devices[sid];
        const other = Boolean(mine && mine.pub !== d.pub);
        if (other) addFlag({ t: 'other', sid }); // allowed, and shown to the teacher (src/worker.js does the same)
        const others = Object.entries(board.devices)
          .filter(([who, dev]) => who !== sid && dev.pub === d.pub)
          .map(([who]) => who);
        if (!mine) board.devices[sid] = { pub: d.pub, tag: deviceTag(d.pub), at: Date.now() };
        if (others.length) addFlag({ t: 'shared', sids: [...others, sid].sort() });
        const ch = crypto.randomBytes(16).toString('hex');
        board.nonces[sid] = { ch, exp: Date.now() + DEVICE_CHALLENGE_MS, pub: d.pub };
        saveBoardsSoon();
        return sendJson(res, 200, {
          ok: true,
          submitted: Boolean(existing) && !cfg.practice,
          graded: Boolean(cfg.key),
          ch,
          tag: board.devices[sid].tag,
          ...(other ? { other: true } : {}),
        });
      }
      const pending = board.nonces[sid];
      const dev = board.devices[sid];
      const signer = pending?.pub || dev?.pub;
      if (
        !signer ||
        !pending ||
        pending.exp < Date.now() ||
        pending.ch !== d.ch ||
        !deviceVerify(signer, d.sig || '', `skimquiz-hw|${hwId}|${sid}|${pending.ch}`)
      ) {
        addFlag({ t: 'unsigned', sid }); // accepted, and shown to the teacher
      }
      if (pending) delete board.nonces[sid];
    }
    if (d.check)
      return sendJson(res, 200, {
        ok: true,
        submitted: Boolean(existing) && !cfg?.practice,
        graded: Boolean(cfg?.key),
      });
    let score;
    let marks;
    let result = null;
    if (cfg?.key) {
      if (!Array.isArray(d.a) || d.a.length > 200) return sendJson(res, 400, { error: 'Send your answers.' });
      result = gradeAnswers(cfg.key, d.a);
      score = result.s;
      marks = result.r;
    } else {
      score = boardScore(d.s);
      marks = boardMarks(d.r);
    }
    const target = boardMake(key);
    if (!target) return sendJson(res, 507, { error: 'The hub is full.' });
    const rows = target.rows;
    const found = rows.find(row => row.k === k);
    const name = sid ? '' : boardName(d.n);
    if (!found) {
      if (rows.length >= 200) return sendJson(res, 403, { error: 'Leaderboard full' });
      if (!sid) {
        target.salt ||= crypto.randomBytes(16).toString('hex'); // random per homework, so the hash cannot be turned back into an address
        const ip = sha256(`hwip:${target.salt}:${ipOf(req)}`).slice(0, 16);
        target.perIp ||= {};
        if ((target.perIp[ip] || 0) >= HW_ROWS_PER_IP)
          return sendJson(res, 429, { error: 'Too many results from this network.' });
        target.perIp[ip] = (target.perIp[ip] || 0) + 1;
      }
      rows.push({
        k,
        n: name,
        s: score,
        t: Date.now(),
        ...(sid ? { sid } : {}),
        ...(marks ? { r: marks } : {}),
        ...(result?.open ? { o: result.open } : {}),
      });
      if (sid && target.progress) delete target.progress[sid];
    } else if (cfg?.key && !cfg.practice) {
      return sendJson(res, 409, { error: 'You already handed in this homework.', submitted: true, s: found.s });
    } else if ((cfg?.key || d.b === 1) && (!cfg || cfg.practice) && score > found.s) {
      Object.assign(found, { s: score, t: Date.now(), ...(sid ? {} : { n: name }), ...(marks ? { r: marks } : {}) });
    }
    rows.sort((a, b) => b.s - a.s || String(a.n).localeCompare(String(b.n)));
    saveBoardsSoon();
    sendJson(res, 200, {
      ok: true,
      rows: rows.map(({ r, o, ...row }) => row),
      until: target.until,
      ...(result ? { result } : {}),
    });
  });
  return true;
}

function secHeaders(host) {
  const self = host && /^[\w.:[\]-]+$/.test(host) ? ` ws://${host} wss://${host}` : '';
  return {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'permissions-policy': 'camera=(), microphone=(self), geolocation=()', // the microphone only for recording a sound in the quiz maker
    'content-security-policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self'; connect-src 'self'${self}; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'`,
  };
}
// Student codes, version 2 (same as the Worker's codeSeal): the browser sends a PBKDF2-stretched code key, and only an HMAC of it,
// keyed with a secret derived from DATA_KEY, is stored. 'p2:' when DATA_KEY is not set. Older homework keeps plain SHA-256 hashes.
const codeKeyOk = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const codePepper = process.env.DATA_KEY
  ? crypto.createHash('sha256').update(`skimquiz-pepper:${process.env.DATA_KEY}`).digest()
  : null;
const codeSeal = ck =>
  codePepper
    ? `p2k:${crypto.createHmac('sha256', codePepper).update(ck).digest('hex')}`
    : `p2:${sha256(`skimquiz-code:${ck}`)}`;
const playerRejoinKey = (roomToken, id) =>
  crypto
    .createHmac('sha256', String(roomToken || ''))
    .update(id)
    .digest('hex')
    .slice(0, 24);

// Shared quizzes, same API as the Worker (src/worker.js shareApi), kept as files in ./shares (next to this file) for 30 days.
// The bodies are ciphertext made in the browser; gallery entries carry their key, secret links do not.
const SHARE_DIR = path.join(DATA_DIR, 'shares');
const SHARE_MAX = 25 * 1024 * 1024;
const SHARE_KEEP_MS = 30 * 24 * 3600 * 1000;
const SHARE_TOTAL = Math.max(1, Number(process.env.SHARE_TOTAL_MB) || 2048) * 1024 * 1024;
const UPLOADS_AT_ONCE = 4;
const REPORT_HIDE = 3;
const REPORT_SALT = process.env.DATA_KEY || crypto.randomBytes(16).toString('hex');
const shareHits = new Map(); // address -> upload times in the last minute
let uploading = 0;
setInterval(() => {
  const now = Date.now();
  for (const [ip, times] of shareHits) if (!times.some(time => now - time < 60000)) shareHits.delete(ip);
}, 60000).unref();
const clip = (value, max) =>
  String(value ?? '')
    .replace(/[\u0000-\u001f<>]/g, ' ')
    .trim()
    .slice(0, max);
// Gallery filters, checked the same way on the Worker and the Wi-Fi hub (src/worker.js galleryFilters).
const GALLERY_TYPES = ['quiz', 'passage', 'lesson', 'flashcards', 'tickets', 'exam'];
const GALLERY_LENGTHS = { s: [0, 10], m: [11, 25], l: [26, 100000] };
function galleryFilters(sp) {
  const pick = (value, ok) => (ok(value) ? value : '');
  const subjects = String(sp.get('subject') || '')
    .split(',')
    .filter(s => /^[a-z-]{2,24}$/.test(s))
    .slice(0, 20);
  return {
    q: clip(sp.get('q'), 60).toLowerCase(),
    subject: [...new Set(subjects)].join(','),
    level: pick(String(sp.get('level') || ''), v => /^[a-z-]{2,24}$/.test(v)),
    type: pick(String(sp.get('type') || ''), v => GALLERY_TYPES.includes(v)),
    len: pick(String(sp.get('len') || ''), v => Object.hasOwn(GALLERY_LENGTHS, v)),
    lang: pick(String(sp.get('lang') || '').toLowerCase(), v => /^[a-z]{2,8}$/.test(v)),
    open: sp.get('open') === '1' ? '1' : '',
    sort: ['most', 'few'].includes(sp.get('sort')) ? sp.get('sort') : 'new',
    cursor: clip(sp.get('cursor'), 60),
  };
}
const metaFile = id => path.join(SHARE_DIR, `${id}.json`);
const binFile = id => path.join(SHARE_DIR, `${id}.bin`);
const readMeta = id => {
  try {
    return JSON.parse(fs.readFileSync(metaFile(id), 'utf8'));
  } catch {
    return null;
  }
};
const writeMeta = meta => fs.writeFileSync(metaFile(meta.id), JSON.stringify(meta));
// Every share's metadata, kept in memory so the gallery does not read every file on each request.
const shareIndex = new Map();
let shareBytes = 0;
function removeShare(id) {
  const meta = shareIndex.get(id);
  if (meta) shareBytes -= meta.size || 0;
  shareIndex.delete(id);
  fs.rmSync(binFile(id), { force: true });
  fs.rmSync(metaFile(id), { force: true });
}
function loadShares() {
  let names = [];
  try {
    names = fs.readdirSync(SHARE_DIR).filter(name => name.endsWith('.json'));
  } catch {
    return;
  }
  for (const name of names) {
    const meta = readMeta(name.slice(0, -5));
    if (!meta?.id) continue;
    if (!meta.size) {
      try {
        meta.size = fs.statSync(binFile(meta.id)).size;
      } catch {
        meta.size = 0;
      }
    }
    shareIndex.set(meta.id, meta);
    shareBytes += meta.size;
  }
}
function sweepShares() {
  const cutoff = Date.now() - SHARE_KEEP_MS;
  for (const [id, meta] of shareIndex) if (!(meta.at > cutoff)) removeShare(id);
}
loadShares();
sweepShares();
setInterval(sweepShares, 3600 * 1000).unref();
const adminOk = req =>
  Boolean(process.env.ADMIN_TOKEN) &&
  safeEqual(sha256(req.headers['x-admin-token'] || ''), sha256(process.env.ADMIN_TOKEN));

function cleanGallery(meta) {
  if (typeof meta?.key !== 'string' || !/^([\w-]{22}|[\w-]{43})$/.test(meta.key)) return null;
  return {
    title: clip(meta.title, 100) || 'Untitled quiz',
    description: clip(meta.description, 300),
    subject: /^[a-z-]{2,24}$/.test(String(meta.subject || '')) ? meta.subject : 'other',
    level: /^[a-z-]{2,24}$/.test(String(meta.level || '')) ? meta.level : '',
    type: ['quiz', 'passage', 'lesson', 'flashcards', 'tickets'].includes(meta.type) ? meta.type : 'quiz',
    pics: Math.max(0, Math.min(500, Number.parseInt(meta.pics, 10) || 0)),
    design: ['exam', 'exam-night'].includes(meta.design) ? meta.design : '',
    pool: Math.max(0, Math.min(1000, Number.parseInt(meta.pool, 10) || 0)),
    count: Math.max(0, Math.min(1000, Number.parseInt(meta.count, 10) || 0)),
    lang: clip(meta.lang, 8),
    dl: meta.dl !== false,
    reuse: meta.reuse !== false,
    key: meta.key,
  };
}

function shareApi(req, res, p, url) {
  const one = p.match(/^\/api\/share\/([a-z2-9]{9})$/);
  if (p === '/api/gallery' && req.method === 'GET') {
    const f = galleryFilters(url.searchParams);
    const subjects = f.subject ? f.subject.split(',') : [];
    const cutoff = Date.now() - SHARE_KEEP_MS;
    const count = item => Number.parseInt(item.count, 10) || 0;
    const items = [...shareIndex.values()]
      .filter(meta => meta.gallery && meta.at > cutoff && (meta.reports || []).length < REPORT_HIDE)
      .map(meta => ({ subject: 'other', level: '', ...meta.gallery, id: meta.id, at: meta.at }))
      .filter(item => (!subjects.length || subjects.includes(item.subject)) && (!f.level || item.level === f.level))
      .filter(item => !f.type || (f.type === 'exam' ? Boolean(item.design) : item.type === f.type))
      .filter(item => !f.len || (count(item) >= GALLERY_LENGTHS[f.len][0] && count(item) <= GALLERY_LENGTHS[f.len][1]))
      .filter(item => !f.lang || String(item.lang || '').toLowerCase() === f.lang)
      .filter(item => !f.open || (item.dl !== false && item.reuse !== false))
      .filter(item => !f.q || `${item.title} ${item.description}`.toLowerCase().includes(f.q))
      .sort((a, b) => b.at - a.at)
      .slice(0, 5000) // only the newest 5,000 are listed (same as the Worker)
      .sort(
        (a, b) =>
          (f.sort === 'most' ? count(b) - count(a) : f.sort === 'few' ? count(a) - count(b) : 0) ||
          b.at - a.at ||
          (b.id < a.id ? -1 : 1)
      );
    const from = Math.max(0, Number.parseInt(url.searchParams.get('cursor'), 10) || 0);
    return sendJson(res, 200, {
      items: items.slice(from, from + 30),
      cursor: from + 30 < items.length ? String(from + 30) : null,
    });
  }
  if (p === '/api/gallery/report' && req.method === 'POST') {
    return readBody(req, 200, text => {
      let d = {};
      try {
        d = JSON.parse(text || '{}');
      } catch {
        /* checked below */
      }
      const meta = shareIndex.get(String(d?.id || ''));
      if (!meta?.gallery) return sendJson(res, 404, { error: 'Not found' });
      const who = sha256(`report:${REPORT_SALT}:${ipOf(req)}`).slice(0, 24);
      meta.reports = [...new Set([...(meta.reports || []), who])].slice(0, 50);
      writeMeta(meta);
      return sendJson(res, 200, { ok: true, hidden: meta.reports.length >= REPORT_HIDE });
    });
  }
  if (p.startsWith('/api/admin/')) {
    if (!adminOk(req)) return sendJson(res, 403, { error: 'Forbidden' });
    if (p === '/api/admin/reported' && req.method === 'GET') {
      return sendJson(res, 200, {
        items: [...shareIndex.values()]
          .filter(meta => meta.gallery && (meta.reports || []).length)
          .map(meta => ({
            ...meta.gallery,
            id: meta.id,
            at: meta.at,
            reports: meta.reports.length,
            hidden: meta.reports.length >= REPORT_HIDE,
          })),
      });
    }
    const target = p.match(/^\/api\/admin\/(share|unhide)\/([a-z2-9]{9})$/);
    if (target && target[1] === 'share' && req.method === 'DELETE') {
      removeShare(target[2]);
      return sendJson(res, 200, { ok: true });
    }
    if (target && target[1] === 'unhide' && req.method === 'POST') {
      const meta = shareIndex.get(target[2]);
      if (meta) {
        meta.reports = [];
        writeMeta(meta);
      }
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 404, { error: 'Not found' });
  }
  if (p === '/api/share' && req.method === 'POST') {
    // At most 5 uploads a minute from one address, like the Worker's SHARE_RATE binding.
    const ip = ipOf(req);
    const now = Date.now();
    const recent = (shareHits.get(ip) || []).filter(time => now - time < 60000);
    if (recent.length >= 5)
      return sendJson(res, 429, { error: 'Too many uploads from this network. Wait a minute and try again.' });
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > SHARE_MAX) return sendJson(res, 413, { error: 'The quiz is too big to share (25 MB at most).' });
    if (shareBytes + Math.max(declared, 1) > SHARE_TOTAL)
      return sendJson(res, 507, {
        error: 'The hub is out of space for shared quizzes. Delete old ones or send the .md file instead.',
      });
    if (uploading >= UPLOADS_AT_ONCE)
      return sendJson(res, 503, { error: 'Busy with other uploads. Try again in a moment.' });
    recent.push(now);
    shareHits.set(ip, recent);
    let gallery = null;
    const raw = req.headers['x-share-gallery'];
    if (raw) {
      if (String(raw).length > 4000) return sendJson(res, 400, { error: 'Gallery details are too long.' });
      try {
        gallery = cleanGallery(JSON.parse(Buffer.from(String(raw), 'base64').toString('utf8')));
      } catch {
        /* checked below */
      }
      if (!gallery) return sendJson(res, 400, { error: 'Bad gallery details.' });
    }
    uploading += 1;
    let finished = false;
    const finish = () => {
      if (!finished) {
        finished = true;
        uploading -= 1;
      }
    };
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > SHARE_MAX) {
        sendJson(res, 413, { error: 'The quiz is too big to share (25 MB at most).' });
        finish();
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('close', finish);
    req.on('end', () => {
      finish();
      if (!size || size > SHARE_MAX) return sendJson(res, 400, { error: 'Empty upload.' });
      if (shareBytes + size > SHARE_TOTAL)
        return sendJson(res, 507, { error: 'The hub is out of space for shared quizzes.' });
      fs.mkdirSync(SHARE_DIR, { recursive: true });
      const id = Array.from(crypto.randomBytes(9), b => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
      const token = crypto.randomBytes(24).toString('hex');
      const at = Date.now();
      fs.writeFileSync(binFile(id), Buffer.concat(chunks));
      const meta = { id, del: sha256(token), at, size, gallery };
      writeMeta(meta);
      shareIndex.set(id, meta);
      shareBytes += size;
      sendJson(res, 200, { id, token, at });
    });
    return;
  }
  if (one && req.method === 'GET') {
    const meta = shareIndex.get(one[1]);
    if (!meta || !(meta.at > Date.now() - SHARE_KEEP_MS)) {
      if (meta) removeShare(one[1]);
      return sendJson(res, 404, { error: 'This shared quiz was deleted, expired (30 days), or never existed.' });
    }
    fs.readFile(binFile(one[1]), (err, body) => {
      if (err) return sendJson(res, 404, { error: 'This shared quiz was deleted or never existed.' });
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'cache-control': 'private, max-age=300',
        'x-content-type-options': 'nosniff',
      });
      res.end(body);
    });
    return;
  }
  if (one && req.method === 'DELETE') {
    const meta = shareIndex.get(one[1]);
    if (!meta) return sendJson(res, 200, { ok: true, gone: true });
    const token = String(req.headers['x-delete-token'] || '');
    if (!/^[0-9a-f]{48}$/.test(token) || !safeEqual(sha256(token), meta.del))
      return sendJson(res, 403, { error: 'Only the person who shared this quiz can delete it.' });
    removeShare(one[1]);
    return sendJson(res, 200, { ok: true, gallery: Boolean(meta.gallery) });
  }
  return sendJson(res, 405, { error: 'Method not allowed' });
}

const DEFAULT_STUN = 'stun:stun.cloudflare.com:3478';

function iceServers() {
  // STUN_URLS: comma-separated stun: addresses, or "none". Default: Cloudflare's public STUN server (the hosted site already
  // runs on Cloudflare, so no other company is involved). On one Wi-Fi network phones connect without STUN at all.
  const stunSetting = String(process.env.STUN_URLS ?? '').trim();
  const stun =
    stunSetting.toLowerCase() === 'none'
      ? []
      : (stunSetting || DEFAULT_STUN)
          .split(',')
          .map(item => item.trim())
          .filter(item => /^stuns?:[^\s]+$/.test(item))
          .slice(0, 4);
  const list = stun.length ? [{ urls: stun }] : [];
  const urls = String(process.env.TURN_URLS || '')
    .split(',')
    .map(item => item.trim())
    .filter(item => /^turns?:/.test(item));
  if (urls.length)
    list.push({
      urls,
      username: String(process.env.TURN_USERNAME || ''),
      credential: String(process.env.TURN_CREDENTIAL || ''),
    });
  return list;
}

/* ---------- Self-signed certificate for --https, made with Node's crypto only (no openssl, no packages) ----------
   An ECDSA P-256 key and an X.509 v3 certificate for "SkimQuiz hub", valid 397 days, naming localhost and every IPv4 address
   of this computer. Kept in DATA_DIR/hub-https/ and made again when the computer's addresses change (a new Wi-Fi network),
   so phones accept it once per network. */
const der = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  const n = body.length;
  const len = n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 0xff]);
  return Buffer.concat([Buffer.from([tag]), len, body]);
};
const derOid = text => {
  const [a, b, ...rest] = text.split('.').map(Number);
  const bytes = [40 * a + b];
  for (const value of rest) {
    const chunk = [value & 0x7f];
    for (let v = value >> 7; v > 0; v >>= 7) chunk.unshift((v & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return der(0x06, Buffer.from(bytes));
};
const derTime = date => der(0x17, Buffer.from(date.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
const derName = cn => der(0x30, der(0x31, der(0x30, derOid('2.5.4.3'), der(0x0c, Buffer.from(cn)))));

function hubAddresses() {
  const ips = ['127.0.0.1'];
  for (const list of Object.values(os.networkInterfaces()))
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) ips.push(i.address);
  return [...new Set(ips)];
}

function makeSelfSignedCert(ips) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  serial[0] |= 0x01;
  const sigAlg = der(0x30, derOid('1.2.840.10045.4.3.2'));
  const now = Date.now();
  const altNames = der(
    0x30,
    der(0x82, Buffer.from('localhost')),
    ...ips.map(ip => der(0x87, Buffer.from(ip.split('.').map(Number))))
  );
  const extensions = der(
    0xa3,
    der(
      0x30,
      der(0x30, derOid('2.5.29.17'), der(0x04, altNames)),
      der(0x30, derOid('2.5.29.19'), der(0x01, Buffer.from([0xff])), der(0x04, der(0x30))),
      der(0x30, derOid('2.5.29.37'), der(0x04, der(0x30, derOid('1.3.6.1.5.5.7.3.1'))))
    )
  );
  const tbs = der(
    0x30,
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    sigAlg,
    derName('SkimQuiz hub'),
    der(0x30, derTime(new Date(now - 3600e3)), derTime(new Date(now + 397 * 86400e3))),
    derName('SkimQuiz hub'),
    publicKey.export({ type: 'spki', format: 'der' }),
    extensions
  );
  const signature = crypto.sign('sha256', tbs, privateKey);
  const cert = der(0x30, tbs, sigAlg, der(0x03, Buffer.from([0]), signature));
  const pem = `-----BEGIN CERTIFICATE-----\n${cert
    .toString('base64')
    .match(/.{1,64}/g)
    .join('\n')}\n-----END CERTIFICATE-----\n`;
  return { cert: pem, key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

function httpsOptions() {
  if (process.env.HTTPS_CERT && process.env.HTTPS_KEY)
    return {
      cert: fs.readFileSync(process.env.HTTPS_CERT),
      key: fs.readFileSync(process.env.HTTPS_KEY),
      own: true,
    };
  const dir = path.join(DATA_DIR, 'hub-https');
  const certFile = path.join(dir, 'cert.pem');
  const keyFile = path.join(dir, 'key.pem');
  const ips = hubAddresses();
  try {
    const cert = fs.readFileSync(certFile);
    const x509 = new crypto.X509Certificate(cert);
    const covered = ips.every(ip => x509.checkIP(ip));
    if (covered && Date.parse(x509.validTo) > Date.now() + 7 * 86400e3)
      return { cert, key: fs.readFileSync(keyFile), fingerprint: x509.fingerprint256 };
  } catch {
    /* none yet, or unreadable: make a new one */
  }
  const made = makeSelfSignedCert(ips);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyFile, made.key, { mode: 0o600 });
  fs.writeFileSync(certFile, made.cert);
  return { ...made, fingerprint: new crypto.X509Certificate(made.cert).fingerprint256, fresh: true };
}

const TLS = HTTPS_ON ? httpsOptions() : null;
const onRequest = (req, res) => {
  let p;
  let url;
  try {
    url = new URL(req.url, 'http://x');
    p = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400);
    return res.end('Bad request');
  }
  if (req.method === 'GET' && p.startsWith('/api/') && !readRateOk(req))
    return sendJson(res, 429, { error: 'Too many requests from this network. Wait a minute.' });
  if (p === '/api/health') return sendJson(res, 200, { ok: true, service: 'skimquiz-lan-hub' });
  if (p === '/api/ice') return sendJson(res, 200, { iceServers: iceServers() });
  if (
    p === '/api/gallery' ||
    p.startsWith('/api/gallery/') ||
    p.startsWith('/api/share') ||
    p.startsWith('/api/admin/')
  )
    return shareApi(req, res, p, url);
  if (p.startsWith('/api/') && boardApi(req, res, p, url)) return;
  if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'Not found' });
  const snapPath = p.match(/^\/room\/([A-Z0-9]{4,8})\/snap$/);
  if (snapPath) {
    // The live game's saved copy, sealed in the teacher's browser (see snapRequest in src/worker.js). Kept in memory with the room.
    const room = rooms.get(snapPath[1]);
    if (!hwRateOk(req))
      return sendJson(res, 429, { error: 'Too many requests from this network. Try again in a minute.' });
    if (!room) return sendJson(res, 404, { error: 'No live room' });
    if (!safeEqual(String(req.headers['x-host-token'] || ''), room.token))
      return sendJson(res, 403, { error: 'Not your room' });
    if (req.method === 'GET')
      return room.snap ? sendJson(res, 200, { d: room.snap }) : sendJson(res, 404, { error: 'Nothing saved' });
    if (req.method !== 'PUT') return sendJson(res, 405, { error: 'Method not allowed' });
    return readBody(req, 1_500_000, text => {
      if (!text || !/^[A-Za-z0-9+/=_-]+$/.test(text)) return sendJson(res, 400, { error: 'Bad snapshot' });
      room.snap = text;
      sendJson(res, 200, { ok: true });
    });
  }
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT + path.sep)) {
    res.writeHead(403);
    return res.end();
  }
  fs.readFile(file, (err, body) => {
    // Running the source folder: there is no converted /js-es5/ copy, so the browser gets the /js/ file (works on modern browsers).
    if (err && p.startsWith('/js-es5/'))
      return fs.readFile(path.join(ROOT, 'js', path.basename(p)), (err2, body2) => {
        if (err2) {
          res.writeHead(404);
          return res.end('Not found');
        }
        sendStatic(req, res, MIME['.js'], body2);
      });
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    sendStatic(req, res, MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', body);
  });
};

// With --https one port answers both: TLS goes to the https server, and a plain http request (someone typed http://) is sent
// to the https:// address instead.
const server = TLS ? https.createServer({ cert: TLS.cert, key: TLS.key }, onRequest) : http.createServer(onRequest);
const redirectToHttps = http.createServer((req, res) => {
  const host = String(req.headers.host || '').replace(/[^\w.:[\]-]/g, '') || `localhost:${PORT}`;
  res.writeHead(301, { location: `https://${host}${req.url.startsWith('/') ? req.url : '/'}`, connection: 'close' });
  res.end();
});
const front = TLS
  ? net.createServer(socket => {
      socket.on('error', () => {});
      // Read exactly one byte to tell TLS (0x16) from plain http, put it back and hand the socket on. ('readable' + read(1)
      // keeps the byte in the stream the TLS layer reads; a 'data' listener would lose it.)
      socket.once('readable', () => {
        const first = socket.read(1);
        if (!first) return socket.destroy();
        socket.unshift(first);
        (first[0] === 0x16 ? server : redirectToHttps).emit('connection', socket);
      });
    })
  : server;

// Static files: an ETag so a phone that already has a file gets a tiny "304 Not Modified", and gzip for text, so 30 phones joining
// at once over the classroom router download about a quarter of the bytes. Compressed copies are kept in memory by content hash.
const gzipCache = new Map();
function sendStatic(req, res, type, body) {
  const etag = `"${crypto.createHash('sha1').update(body).digest('base64url').slice(0, 16)}"`;
  const headers = {
    ...secHeaders(req.headers.host),
    'content-type': type,
    'cache-control': 'no-cache',
    etag,
    vary: 'accept-encoding',
  };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  const text = /^(text\/|application\/(javascript|json|manifest\+json)|image\/svg)/.test(type);
  if (text && body.length > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
    let gz = gzipCache.get(etag);
    if (!gz) {
      gz = zlib.gzipSync(body, { level: 9 });
      if (gzipCache.size > 300) gzipCache.clear();
      gzipCache.set(etag, gz);
    }
    res.writeHead(200, { ...headers, 'content-encoding': 'gzip', 'content-length': gz.length });
    return res.end(gz);
  }
  res.writeHead(200, { ...headers, 'content-length': body.length });
  res.end(body);
}

function frame(op, data) {
  const b = Buffer.from(data),
    n = b.length;
  let h;
  if (n < 126) h = Buffer.from([0x80 | op, n]);
  else if (n < 65536) h = Buffer.from([0x80 | op, 126, n >> 8, n & 255]);
  else {
    h = Buffer.alloc(10);
    h[0] = 0x80 | op;
    h[1] = 127;
    h.writeBigUInt64BE(BigInt(n), 2);
  }
  return Buffer.concat([h, b]);
}
const send = (s, obj) => {
  if (s && !s.destroyed) s.write(frame(1, JSON.stringify(obj)));
};
const closeWith = (s, code, reason) => {
  if (!s || s.destroyed) return;
  const body = Buffer.alloc(2 + Buffer.byteLength(reason));
  body.writeUInt16BE(code, 0);
  body.write(reason, 2);
  s.end(frame(8, body));
};

function listen(socket, onText, onClose) {
  let buf = Buffer.alloc(0);
  socket.on('data', chunk => {
    if (buf.length + chunk.length > 131072) return socket.destroy();
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      if (!(buf[1] & 0x80)) return socket.destroy(); // RFC 6455: client frames must be masked
      let len = buf[1] & 127,
        off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      if (len > 65536) return socket.destroy();
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4);
      const payload = Buffer.from(buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < len; i += 1) payload[i] ^= mask[i & 3];
      const op = buf[0] & 15;
      buf = buf.subarray(off + 4 + len);
      if (op === 8) return socket.end(frame(8, ''));
      if (op === 9) socket.write(frame(10, payload));
      else if (op === 1 && len <= 12000) onText(payload.toString());
    }
  });
  socket.on('close', onClose);
  socket.on('error', () => {});
}

// Host connections (opening or rejoining a room) per network address: 30 a minute, like the Worker's HUB_RATE binding, so one script
// cannot fill all ROOMS_MAX rooms and lock real teachers out.
const hostHits = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [ip, times] of hostHits) if (!times.some(t => now - t < 60000)) hostHits.delete(ip);
}, 60000).unref();
function hostAllowed(ip) {
  const now = Date.now();
  const recent = (hostHits.get(ip) || []).filter(t => now - t < 60000);
  if (recent.length >= 30) return false;
  recent.push(now);
  hostHits.set(ip, recent);
  return true;
}

function joinAllowed(room, ip) {
  const now = Date.now();
  room.joins ||= new Map();
  const recent = (room.joins.get(ip) || []).filter(time => now - time < 60000);
  if (recent.length >= JOINS_PER_IP_MIN) {
    room.joins.set(ip, recent);
    return false;
  }
  recent.push(now);
  room.joins.set(ip, recent);
  return true;
}

server.on('upgrade', (req, socket) => {
  socket.on('error', () => {});
  const u = new URL(req.url, 'http://x');
  const m = u.pathname.match(/^\/room\/([A-Z0-9]{4,8})$/);
  const key = req.headers['sec-websocket-key'];
  const reject = status => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  if (!m || !key) return reject('400 Bad Request');
  // Browsers always send Origin on a WebSocket: another site cannot open rooms from its own pages.
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host !== req.headers.host) return reject('403 Forbidden');
    } catch {
      return reject('403 Forbidden');
    }
  }
  const isHost = u.searchParams.get('role') === 'host';
  const token = u.searchParams.get('token') || '';
  let room = rooms.get(m[1]);
  let verifiedPid = '';
  let denied = null;
  if (isHost && !hostAllowed(ipOf(req))) return reject('429 Too Many Requests');
  if (isHost) {
    // While a room exists its code belongs to the host that opened it, connected or not, so nobody can take it over when the
    // teacher's connection drops.
    if (token.length < 8 || (room && !safeEqual(room.token, token))) return reject('409 Conflict');
    if (!room) {
      if (rooms.size >= ROOMS_MAX) return reject('503 Service Unavailable');
      // The host chooses when the room closes (5 minutes to 3 days from now; 6 hours if none is given). Fixed when the room opens.
      const now = Date.now();
      const asked = Number(u.searchParams.get('expires'));
      const expires = Math.min(
        now + ROOM_MAX_MS,
        Math.max(now + ROOM_MIN_MS, Number.isFinite(asked) && asked > 0 ? asked : now + ROOM_DEFAULT_MS)
      );
      boards.delete(`room:${m[1]}`); // a new room starts with an empty leaderboard
      const jh = u.searchParams.get('jh') || '';
      rooms.set(
        m[1],
        (room = { players: new Map(), token, joinHash: isHex64(jh) ? jh : '', banned: new Set(), locked: false })
      );
      const created = room;
      created.expiry = setTimeout(() => {
        if (rooms.get(m[1]) !== created) return;
        rooms.delete(m[1]);
        created.host?.destroy();
        created.players.forEach(p => p.destroy());
      }, expires - now);
    }
    if (room.host) {
      send(room.host, { t: 'moved' });
      const old = room.host;
      setTimeout(() => old.destroy(), 50);
    }
  } else {
    if (!room?.host) return reject('404 Not Found');
    if (!joinAllowed(room, ipOf(req))) return reject('429 Too Many Requests');
    const wanted = u.searchParams.get('pid') || '';
    const givenKey = u.searchParams.get('rkey') || '';
    if (/^[a-f0-9-]{8,16}$/.test(wanted) && room.token && safeEqual(givenKey, playerRejoinKey(room.token, wanted)))
      verifiedPid = wanted;
    const replacing = Boolean(verifiedPid && room.players.has(verifiedPid));
    if (room.joinHash && !safeEqual(sha256(u.searchParams.get('jp') || ''), room.joinHash))
      denied = [
        'key',
        4001,
        'This room is encrypted. Open the full join link from the host (or scan the QR code); the code alone is not enough.',
      ];
    else if (verifiedPid && room.banned.has(verifiedPid))
      denied = ['kicked', 4003, 'The host removed you from this room.'];
    else if (!verifiedPid && room.locked)
      denied = ['locked', 4002, 'The host has locked this room. Ask them to unlock it.'];
    else if (!replacing && room.players.size >= ROOM_PLAYERS_MAX) denied = ['full', 4004, 'This room is full.'];
  }
  const accept = crypto
    .createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
  );
  if (denied) {
    // Accepted only to tell the player why (a refused upgrade gives the browser no reason).
    send(socket, { t: 'denied', why: denied[0], message: denied[2] });
    closeWith(socket, denied[1], denied[0]);
    return;
  }

  if (isHost) {
    room.host = socket;
    // A teacher who comes back is told who is still connected, and the players that the teacher is back.
    for (const [pid, p] of room.players) {
      send(socket, { t: 'join', id: pid, name: p.sqName || 'Player' });
      send(p, { t: 'hoston' });
    }
    listen(
      socket,
      text => {
        let d;
        try {
          d = JSON.parse(text);
        } catch {
          return;
        }
        if (d.deleteBoard) {
          boards.delete(`room:${m[1]}`);
          saveBoardsSoon();
          return;
        }
        if (typeof d.kick === 'string' && /^[a-f0-9-]{8,16}$/.test(d.kick)) {
          room.banned.add(d.kick);
          const target = room.players.get(d.kick);
          if (target) {
            send(target, { t: 'denied', why: 'kicked', message: 'The host removed you from this room.' });
            closeWith(target, 4003, 'kicked');
          }
          return;
        }
        if (typeof d.lock === 'boolean') {
          room.locked = d.lock;
          return;
        }
        if (Array.isArray(d.board)) {
          const board = boardMake(`room:${m[1]}`);
          if (board) saveBoardsSoon();
          if (board)
            board.rows = d.board
              .slice(0, 100)
              .map((row, i) => ({ k: String(i), n: boardName(row?.n), s: boardScore(row?.s) }))
              .sort((a, b) => b.s - a.s);
          return;
        }
        const out = { t: 'h', d: d.d };
        if (typeof d.to === 'string') send(room.players.get(d.to), out);
        else for (const p of room.players.values()) send(p, out);
      },
      () => {
        if (room.host !== socket) return;
        room.host = null;
        for (const p of room.players.values()) send(p, { t: 'hostoff' });
        // The room waits 30 minutes for the teacher to come back (reload, sleep, another device) before it closes.
        setTimeout(
          () => {
            if (!room.host && rooms.get(m[1]) === room) {
              rooms.delete(m[1]);
              clearTimeout(room.expiry);
              room.players.forEach(p => p.destroy());
            }
          },
          30 * 60 * 1000
        );
      }
    );
  } else {
    const id = verifiedPid || crypto.randomBytes(4).toString('hex');
    const rkey = room.token ? playerRejoinKey(room.token, id) : '';
    const prev = room.players.get(id);
    if (prev && prev !== socket) prev.destroy();
    const name =
      (u.searchParams.get('name') || '')
        .replace(/[<>\u0000-\u001f]/g, '')
        .trim()
        .slice(0, 24) || 'Player';
    socket.sqName = name;
    room.players.set(id, socket);
    send(socket, { t: 'hello', id, rkey });
    send(room.host, { t: 'join', id, name });
    let recent = [],
      total = 0;
    listen(
      socket,
      text => {
        const now = Date.now();
        recent = recent.filter(time => now - time < 5000);
        recent.push(now);
        total += 1;
        if (total > PLAYER_MSG_MAX || recent.length > 20) return socket.destroy();
        try {
          send(room.host, { t: 'p', id, d: JSON.parse(text) });
        } catch {
          /* ignore bad JSON */
        }
      },
      () => {
        if (room.players.get(id) === socket) {
          room.players.delete(id);
          send(room.host, { t: 'leave', id });
        }
      }
    );
  }
});

front.listen(PORT, HOST, () => {
  const scheme = TLS ? 'https' : 'http';
  console.log(`SkimQuiz hub running. Host and players open one of:`);
  if (HOST === '0.0.0.0')
    for (const list of Object.values(os.networkInterfaces()))
      for (const i of list || [])
        if (i.family === 'IPv4' && !i.internal) console.log(`  ${scheme}://${i.address}:${PORT}`);
  console.log(`  ${scheme}://localhost:${PORT}  (this computer)`);
  if (!process.env.DATA_KEY)
    console.log(
      'Note: DATA_KEY is not set, so saved results are not encrypted on disk. Set it to the output of: openssl rand -base64 32'
    );
  else if (process.env.DATA_KEY.length < 24)
    console.log('Warning: DATA_KEY is short. Use a long random value (openssl rand -base64 32), not a password.');
  if (!TLS)
    console.log(
      'Note: plain http on Wi-Fi is not encrypted, and browsers switch off their own encryption on it. Start with --https to fix both.'
    );
  else if (TLS.own) console.log('https: using your certificate (HTTPS_CERT, HTTPS_KEY).');
  else {
    console.log(
      `https: self-signed certificate${TLS.fresh ? ' (new)' : ''}. The first time, each phone shows a warning: tap Advanced, then Proceed.`
    );
    console.log(`  Certificate fingerprint (SHA-256): ${TLS.fingerprint}`);
  }
});
process.on('SIGTERM', () => front.close(() => process.exit(0)));
