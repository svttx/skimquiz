/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
import { DurableObject } from 'cloudflare:workers';

const ROOM_MIN_MS = 5 * 60 * 1000;
const ROOM_DEFAULT_MS = 6 * 3600 * 1000;
const ROOM_MAX_MS = 3 * 24 * 3600 * 1000;
const ROOM_PLAYERS_MAX = 100;
const PLAYER_MSG_MAX = 600; // messages one player connection may send in a whole room (a 200-question quiz without a direct link needs ~400)
const PLAYER_BURST_MAX = 20; // messages one player connection may send within 5 seconds
const JOINS_PER_IP_MIN = 200; // player connections one network address may open per room per minute: a whole school shares one address, so this only
// stops floods (the room holds 100 players; people without the link are refused by the join proof anyway)
const BANNED_MAX = 300;
const BOARD_KEEP_MS = 7 * 24 * 3600 * 1000; // live leaderboards (nickname + points only) are deleted 7 days after their first entry
const BOARD_MAX = 200; // rows per leaderboard
const BOARD_BODY_MAX = 80_000; // characters of one homework submission (graded homework sends every answer, typed ones up to 160 characters)
const HW_MAX_DUE_MS = 14 * 24 * 3600 * 1000; // a homework can be due at most 14 days after it is assigned
const HW_KEEP_AFTER_DUE_MS = 7 * 24 * 3600 * 1000; // homework results stay readable for 7 days after the due date
const HW_GRACE_MS = 15 * 60 * 1000; // a student who started just before the deadline can still send their score
const HW_ROWS_PER_IP = 60; // new leaderboard rows one network address may add to one homework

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

// Device lock for class-list homework. The student's browser makes an ECDSA P-256 key pair whose private half can never leave it
// (non-extractable); the server keeps the public half for that student. Each session starts with a fresh single-use challenge that the
// browser signs. Nothing is ever refused for being on another device: a second browser with the same code, or a hand-in that the
// starting browser did not sign, still counts and is flagged for the teacher (flags only, the teacher decides).
// The teacher sees a random device tag per student and flags; nothing about the device itself (no fingerprint, no address) is kept.
const DEVICE_CHALLENGE_MS = 8 * 3600 * 1000;
const FLAGS_MAX = 200;
const PROGRESS_MAX = 24000; // characters of one student's sealed progress
const HW_OPEN_EARLY_MS = 60 * 1000; // clocks differ a little
const b64bytes = text =>
  Uint8Array.from(atob(String(text).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const devicePubOk = pub => typeof pub === 'string' && /^[A-Za-z0-9+/_-]{86,90}={0,2}$/.test(pub);
const deviceTag = async pub => (await sha256(`device:${pub}`)).slice(0, 6).toUpperCase();
async function deviceVerify(pub, sig, text) {
  try {
    const key = await crypto.subtle.importKey('raw', b64bytes(pub), { name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'verify',
    ]);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64bytes(sig), enc.encode(text));
  } catch {
    return false;
  }
}
// Code guessing: 10 wrong codes for one student from one network in 15 minutes, or 60 from anywhere in an hour, pauses that student's
// sign-in (6-character codes have about a billion values, so this makes guessing hopeless) and flags it for the teacher.
const WRONG_WINDOW_MS = 15 * 60 * 1000;
const WRONG_PER_NETWORK = 10;
const WRONG_PER_STUDENT_HOUR = 60;
const challengeText = (hwId, sid, ch) => `skimquiz-hw|${hwId}|${sid}|${ch}`;

const boardName = value =>
  String(value ?? '')
    .replace(/[<>\u0000-\u001f]/g, '')
    .trim()
    .slice(0, 24) || 'Player';
const boardScore = value => Math.max(0, Math.min(10_000_000, Math.round(Number(value) || 0)));
const boardMarks = value => (typeof value === 'string' && /^[01-]{1,200}$/.test(value) ? value : undefined);
const isHex64 = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const clientIp = request => request.headers.get('cf-connecting-ip') || 'unknown';

function secHeaders(host) {
  // connect-src names this site only (wss/ws for the hub), so injected code could not send data anywhere else.
  const self = host ? ` wss://${host} ws://${host}` : '';
  return {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'permissions-policy': 'camera=(), microphone=(self), geolocation=()', // the microphone only for recording a sound in the quiz maker
    'content-security-policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self'; connect-src 'self'${self}; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'`,
  };
}
const withSec = (response, host) => {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(secHeaders(host))) headers.set(k, v);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    },
  });

const enc = new TextEncoder();
const hex = buf => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
const sha256 = async text => hex(await crypto.subtle.digest('SHA-256', enc.encode(String(text))));
// Student codes, version 2. The student's browser stretches the 6-character code with PBKDF2-SHA-256 (100,000 rounds, salted with
// the homework and student id) and sends only that result; the server keeps an HMAC-SHA-256 of it keyed with a secret derived from
// DATA_KEY. A copy of the stored data is useless without DATA_KEY, and even with it every guess costs a full PBKDF2 run.
// 'p2k:' = keyed with DATA_KEY, 'p2:' = DATA_KEY was not set (still stretched). Older homework keeps its plain SHA-256 hashes.
const codeKeyOk = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
async function codeSeal(env, ck) {
  if (!env?.DATA_KEY) return `p2:${await sha256(`skimquiz-code:${ck}`)}`;
  const raw = await crypto.subtle.digest('SHA-256', enc.encode(`skimquiz-pepper:${env.DATA_KEY}`));
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `p2k:${hex(await crypto.subtle.sign('HMAC', key, enc.encode(ck)))}`;
}
async function playerRejoinKey(roomToken, id) {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(String(roomToken || '')),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(id)));
  return Array.from(sig.slice(0, 12), b => b.toString(16).padStart(2, '0')).join('');
}
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Optional Workers Rate Limiting bindings (wrangler.jsonc). Missing binding: allowed. A binding that errors: refused, so an outage
// of the limiter never turns into unlimited uploads.
async function rateOk(binding, key, failOpen = false) {
  if (!binding) return true;
  try {
    return (await binding.limit({ key })).success;
  } catch {
    return failOpen;
  }
}

// Shared quizzes, stored in SQLite-backed Durable Objects (binding SHARE, class ShareBox): free on Workers Free, no R2 bucket
// or card needed. The browser encrypts the quiz (AES-GCM) before upload, so the server stores ciphertext only. Secret links
// keep the key in the URL fragment, which never reaches the server. A quiz the owner lists in the public gallery carries
// its key in the gallery entry, so anyone (the server owner included) can open it.
// Each share lives in its own object (`share:ID`, ciphertext in 2 MB pieces); the gallery is one object (`gallery`) with an
// SQL table; `usage` counts the bytes stored so the free 5 GB can never be filled by one person.
const SHARE_MAX = 25 * 1024 * 1024;
const SHARE_CHUNK = 2 * 1024 * 1024; // a SQLite-backed Durable Object value can be up to 8 MB
const SHARE_META_MAX = 2000;
const SHARE_KEEP_MS = 30 * 24 * 3600 * 1000; // shared quizzes expire automatically after 30 days
const SHARE_TOTAL_DEFAULT_MB = 4096; // all shares together (env SHARE_TOTAL_MB overrides); leaves room under the 5 GB free allowance
const GALLERY_PAGE = 30;
const GALLERY_MAX = 5000; // newest gallery entries kept listed; older shares still open by their link until they expire
const REPORT_HIDE = 3; // a gallery entry reported from this many different networks is hidden until the owner of the server looks at it
const shareId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(9)), b => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
const clip = (value, max) =>
  String(value ?? '')
    .replace(/[\u0000-\u001f<>]/g, ' ')
    .trim()
    .slice(0, max);
function cleanGalleryMeta(raw) {
  let meta;
  try {
    meta = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!meta || typeof meta !== 'object' || typeof meta.key !== 'string' || !/^([\w-]{22}|[\w-]{43})$/.test(meta.key))
    return null;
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
// Gallery filters, checked the same way on the Worker and the Wi-Fi hub (lan-hub.mjs galleryFilters).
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
const shareBox = (env, name) => env.SHARE.get(env.SHARE.idFromName(name));
const internal = (path, init) => new Request(`https://share.internal${path}`, init);
const postJson = body => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

async function adminOk(request, env) {
  if (!env.ADMIN_TOKEN) return false;
  const given = request.headers.get('x-admin-token') || '';
  return safeEqual(await sha256(given), await sha256(env.ADMIN_TOKEN));
}

async function shareApi(request, env, url) {
  if (!env.SHARE)
    return json({ error: 'Sharing is not set up on this server (no Durable Object bound as SHARE).' }, 503);
  if (url.pathname === '/api/gallery' && request.method === 'GET') {
    const params = new URLSearchParams(galleryFilters(url.searchParams));
    return shareBox(env, 'gallery').fetch(internal(`/list?${params}`));
  }
  if (url.pathname === '/api/gallery/report' && request.method === 'POST') {
    if (!(await rateOk(env.HW_RATE, `report:${clientIp(request)}`)))
      return json({ error: 'Too many reports. Wait a minute.' }, 429);
    const body = await request.json().catch(() => ({}));
    if (!/^[a-z2-9]{9}$/.test(String(body?.id || ''))) return json({ error: 'Bad id' }, 400);
    return shareBox(env, 'gallery').fetch(
      internal(
        '/report',
        postJson({
          id: body.id,
          who: (await sha256(`report:${env.DATA_KEY || env.ADMIN_TOKEN || 'skimquiz'}:${clientIp(request)}`)).slice(
            0,
            24
          ),
        })
      )
    );
  }
  // Server owner only (header x-admin-token = the ADMIN_TOKEN secret, set with `npx wrangler secret put ADMIN_TOKEN`).
  if (url.pathname.startsWith('/api/admin/')) {
    if (!(await adminOk(request, env))) return json({ error: 'Forbidden' }, 403);
    if (url.pathname === '/api/admin/reported' && request.method === 'GET')
      return shareBox(env, 'gallery').fetch(internal('/reported'));
    // Undo a mistake or vandalism: put one stored object back the way it was at a moment in the past 30 days (Cloudflare keeps that
    // history for SQLite-backed Durable Objects). POST {kind: 'hw' | 'room' | 'share' | 'gallery', id, at: ISO time or ms}.
    if (url.pathname === '/api/admin/restore' && request.method === 'POST') {
      const d = await request.json().catch(() => ({}));
      const at = typeof d.at === 'string' ? Date.parse(d.at) : Number(d.at);
      if (!Number.isFinite(at) || at > Date.now() || at < Date.now() - 30 * 24 * 3600 * 1000)
        return json({ error: 'Give "at": a time within the last 30 days.' }, 400);
      const id = String(d.id || '');
      const stub =
        d.kind === 'hw' && /^[\w-]{4,40}$/.test(id)
          ? env.HUB.get(env.HUB.idFromName(`hw:${id}`))
          : d.kind === 'room' && /^[A-Z0-9]{4,8}$/.test(id)
            ? env.HUB.get(env.HUB.idFromName(id))
            : d.kind === 'share' && /^[a-z2-9]{9}$/.test(id)
              ? shareBox(env, `share:${id}`)
              : d.kind === 'gallery'
                ? shareBox(env, 'gallery')
                : null;
      if (!stub) return json({ error: 'Give "kind" (hw, room, share or gallery) and a valid "id".' }, 400);
      return stub.fetch(internal('/__restore', postJson({ at })));
    }
    const target = url.pathname.match(/^\/api\/admin\/(share|unhide)\/([a-z2-9]{9})$/);
    if (target && target[1] === 'unhide' && request.method === 'POST')
      return shareBox(env, 'gallery').fetch(internal('/unhide', postJson({ id: target[2] })));
    if (target && target[1] === 'share' && request.method === 'DELETE') {
      const reply = await shareBox(env, `share:${target[2]}`).fetch(
        internal('/delete', { method: 'POST', headers: { 'x-admin': '1' } })
      );
      await shareBox(env, 'gallery').fetch(internal('/remove', postJson({ id: target[2] })));
      return reply;
    }
    return json({ error: 'Not found' }, 404);
  }
  const one = url.pathname.match(/^\/api\/share\/([a-z2-9]{9})$/);
  if (url.pathname === '/api/share' && request.method === 'POST') {
    if (!(await rateOk(env.SHARE_RATE, `share:${clientIp(request)}`)))
      return json({ error: 'Too many uploads from this network. Wait a minute and try again.' }, 429);
    const size = Number(request.headers.get('content-length') || 0);
    if (!size || size > SHARE_MAX) return json({ error: 'The quiz is too big to share (25 MB at most).' }, 413);
    const rawMeta = request.headers.get('x-share-gallery');
    let gallery = null;
    if (rawMeta) {
      if (rawMeta.length > SHARE_META_MAX * 2) return json({ error: 'Gallery details are too long.' }, 400);
      let decoded = '';
      try {
        decoded = new TextDecoder().decode(Uint8Array.from(atob(rawMeta), c => c.charCodeAt(0)));
      } catch {
        return json({ error: 'Bad gallery details.' }, 400);
      }
      gallery = cleanGalleryMeta(decoded);
      if (!gallery) return json({ error: 'Bad gallery details.' }, 400);
    }
    const body = await request.arrayBuffer();
    if (!body.byteLength || body.byteLength > SHARE_MAX)
      return json({ error: 'The quiz is too big to share (25 MB at most).' }, 413);
    const usage = shareBox(env, 'usage');
    const cap = Math.max(1, Number(env.SHARE_TOTAL_MB) || SHARE_TOTAL_DEFAULT_MB) * 1024 * 1024;
    const reserved = await usage.fetch(internal('/reserve', postJson({ bytes: body.byteLength, cap })));
    if (!reserved.ok)
      return json(
        {
          error:
            'The server is out of space for shared quizzes. Try again in a few days, or send the .md file instead.',
        },
        507
      );
    const id = shareId();
    const token = hex(crypto.getRandomValues(new Uint8Array(24)));
    const at = Date.now();
    const stored = await shareBox(env, `share:${id}`).fetch(
      internal('/put', {
        method: 'POST',
        body,
        headers: { 'x-id': id, 'x-del': await sha256(token), 'x-at': String(at), 'x-gallery': gallery ? '1' : '' },
      })
    );
    if (!stored.ok) {
      await usage.fetch(internal('/release', postJson({ bytes: body.byteLength })));
      return json({ error: 'Could not store the quiz. Try again.' }, 500);
    }
    if (gallery) await shareBox(env, 'gallery').fetch(internal('/add', postJson({ id, at, ...gallery })));
    return json({ id, token, at });
  }
  if (one && request.method === 'GET') return shareBox(env, `share:${one[1]}`).fetch(internal('/get'));
  if (one && request.method === 'DELETE') {
    const token = request.headers.get('x-delete-token') || '';
    if (!/^[0-9a-f]{48}$/.test(token))
      return json({ error: 'Only the person who shared this quiz can delete it.' }, 403);
    return shareBox(env, `share:${one[1]}`).fetch(
      internal('/delete', { method: 'POST', headers: { 'x-del': await sha256(token) } })
    );
  }
  return json({ error: 'Method not allowed' }, 405);
}

// One shared quiz (name `share:ID`), the gallery index (name `gallery`) or the byte counter (name `usage`). Reached only through
// shareApi above.
export class ShareBox extends DurableObject {
  // Point-in-time recovery, reached only through /api/admin/restore (the public routes never send this path to an object).
  async restoreTo(request) {
    const { at } = await request.json();
    try {
      const bookmark = await this.ctx.storage.getBookmarkForTime(at);
      await this.ctx.storage.onNextSessionRestoreBookmark(bookmark);
    } catch (error) {
      return json(
        {
          error: `This storage cannot be restored here (${error.message}). Point-in-time recovery works on Cloudflare, not in local dev.`,
        },
        501
      );
    }
    setTimeout(() => this.ctx.abort('restoring'), 0); // restart the object so the restore takes effect
    return json({
      ok: true,
      restoredTo: new Date(at).toISOString(),
      note: 'The object restarts with its data as it was at that time.',
    });
  }

  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
  }
  galleryTable() {
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, at INTEGER NOT NULL, subject TEXT, level TEXT, hay TEXT, data TEXT NOT NULL)`
    );
    this.ctx.storage.sql.exec('CREATE INDEX IF NOT EXISTS entries_at ON entries (at DESC, id DESC)');
    // Sorting by quiz length reads this index instead of every row (the expression must match the ORDER BY in /list exactly).
    this.ctx.storage.sql.exec(
      "CREATE INDEX IF NOT EXISTS entries_cnt ON entries (CAST(json_extract(data, '$.count') AS INTEGER), at DESC, id DESC)"
    );
    this.ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS reports (id TEXT NOT NULL, who TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (id, who))'
    );
  }
  // Removes this share everywhere: its bytes, its gallery entry and its share of the usage counter.
  async forget(meta) {
    const env = this.env;
    if (env?.SHARE && meta) {
      try {
        if (meta.size) await shareBox(env, 'usage').fetch(internal('/release', postJson({ bytes: meta.size })));
        if (meta.gallery && meta.id)
          await shareBox(env, 'gallery').fetch(internal('/remove', postJson({ id: meta.id })));
      } catch {
        /* the gallery list also drops entries older than 30 days on its own */
      }
    }
    await this.ctx.storage.deleteAll();
  }
  async alarm() {
    await this.forget(await this.ctx.storage.get('meta'));
  }
  async fetch(request) {
    const url = new URL(request.url);
    const storage = this.ctx.storage;
    if (url.pathname === '/__restore' && url.host === 'share.internal') return this.restoreTo(request);
    switch (url.pathname) {
      case '/reserve': {
        const { bytes, cap } = await request.json();
        const total = (await storage.get('total')) || 0;
        if (total + bytes > cap) return json({ error: 'full', total }, 507);
        await storage.put('total', total + bytes);
        return json({ ok: true, total: total + bytes });
      }
      case '/release': {
        const { bytes } = await request.json();
        const total = Math.max(0, ((await storage.get('total')) || 0) - (Number(bytes) || 0));
        await storage.put('total', total);
        return json({ ok: true, total });
      }
      case '/put': {
        if (await storage.get('meta')) return json({ error: 'exists' }, 409);
        const bytes = new Uint8Array(await request.arrayBuffer());
        const pieces = Math.ceil(bytes.length / SHARE_CHUNK);
        for (let n = 0; n < pieces; n += 1)
          await storage.put(`c${n}`, bytes.slice(n * SHARE_CHUNK, (n + 1) * SHARE_CHUNK));
        const at = Number(request.headers.get('x-at')) || Date.now();
        const expiresAt = at + SHARE_KEEP_MS;
        await storage.put('meta', {
          id: request.headers.get('x-id') || '',
          del: request.headers.get('x-del'),
          at,
          expiresAt,
          size: bytes.length,
          pieces,
          gallery: request.headers.get('x-gallery') === '1',
        });
        await storage.setAlarm(expiresAt);
        return json({ ok: true, expiresAt });
      }
      case '/get': {
        const meta = await storage.get('meta');
        if (!meta) return json({ error: 'This shared quiz was deleted, expired (30 days), or never existed.' }, 404);
        if (meta.expiresAt && Date.now() >= meta.expiresAt) {
          await this.forget(meta);
          return json(
            { error: 'This shared quiz expired after 30 days. Ask the author to re-upload their local .md copy.' },
            404
          );
        }
        const out = new Uint8Array(meta.size);
        let offset = 0;
        for (let n = 0; n < meta.pieces; n += 1) {
          const piece = await storage.get(`c${n}`);
          out.set(piece, offset);
          offset += piece.length;
        }
        return new Response(out, {
          headers: {
            'content-type': 'application/octet-stream',
            'cache-control': 'private, max-age=300',
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'no-referrer',
          },
        });
      }
      case '/delete': {
        const meta = await storage.get('meta');
        if (!meta) return json({ ok: true, gone: true });
        const admin = request.headers.get('x-admin') === '1'; // set only by shareApi after checking ADMIN_TOKEN
        if (!admin && !safeEqual(request.headers.get('x-del') || '', meta.del || ''))
          return json({ error: 'Only the person who shared this quiz can delete it.' }, 403);
        await this.forget(meta);
        return json({ ok: true, gallery: Boolean(meta.gallery) });
      }
      case '/add': {
        this.galleryTable();
        const entry = await request.json();
        const { id, at, subject, level } = entry;
        storage.sql.exec(
          'INSERT OR REPLACE INTO entries (id, at, subject, level, hay, data) VALUES (?, ?, ?, ?, ?, ?)',
          id,
          at,
          subject,
          level,
          `${entry.title} ${entry.description}`.toLowerCase(),
          JSON.stringify(entry)
        );
        // A very big gallery would make every search slower: only the newest GALLERY_MAX entries stay listed.
        if (Math.random() < 0.05)
          storage.sql.exec(
            `DELETE FROM entries WHERE id IN (SELECT id FROM entries ORDER BY at DESC, id DESC LIMIT -1 OFFSET ${GALLERY_MAX})`
          );
        return json({ ok: true });
      }
      case '/remove': {
        this.galleryTable();
        const { id } = await request.json();
        storage.sql.exec('DELETE FROM entries WHERE id = ?', String(id));
        storage.sql.exec('DELETE FROM reports WHERE id = ?', String(id));
        return json({ ok: true });
      }
      case '/report': {
        this.galleryTable();
        const { id, who } = await request.json();
        if (!storage.sql.exec('SELECT 1 FROM entries WHERE id = ?', String(id)).toArray().length)
          return json({ error: 'Not found' }, 404);
        storage.sql.exec(
          'INSERT OR IGNORE INTO reports (id, who, at) VALUES (?, ?, ?)',
          String(id),
          String(who),
          Date.now()
        );
        const count = storage.sql.exec('SELECT COUNT(*) AS n FROM reports WHERE id = ?', String(id)).one().n;
        return json({ ok: true, hidden: count >= REPORT_HIDE });
      }
      case '/unhide': {
        this.galleryTable();
        const { id } = await request.json();
        storage.sql.exec('DELETE FROM reports WHERE id = ?', String(id));
        return json({ ok: true });
      }
      case '/reported': {
        this.galleryTable();
        const rows = storage.sql
          .exec(
            'SELECT e.id AS id, e.data AS data, COUNT(r.who) AS n FROM entries e JOIN reports r ON r.id = e.id GROUP BY e.id ORDER BY n DESC LIMIT 200'
          )
          .toArray();
        return json({
          items: rows.map(row => ({ ...JSON.parse(row.data), reports: row.n, hidden: row.n >= REPORT_HIDE })),
        });
      }
      case '/list': {
        this.galleryTable();
        const cutoff = Date.now() - SHARE_KEEP_MS;
        storage.sql.exec('DELETE FROM entries WHERE at < ?', cutoff);
        // The filters were checked by galleryFilters() before reaching here; every value still goes in as a bound parameter.
        const f = galleryFilters(url.searchParams);
        const cnt = "CAST(json_extract(data, '$.count') AS INTEGER)";
        const where = ['at >= ?', `id NOT IN (SELECT id FROM reports GROUP BY id HAVING COUNT(*) >= ${REPORT_HIDE})`];
        const args = [cutoff];
        const subjects = f.subject ? f.subject.split(',') : [];
        if (subjects.length) {
          where.push(`subject IN (${subjects.map(() => '?').join(', ')})`);
          args.push(...subjects);
        }
        if (f.level) {
          where.push('level = ?');
          args.push(f.level);
        }
        if (f.type === 'exam') where.push("json_extract(data, '$.design') <> ''");
        else if (f.type) {
          where.push("json_extract(data, '$.type') = ?");
          args.push(f.type);
        }
        if (f.len) {
          where.push(`${cnt} BETWEEN ? AND ?`);
          args.push(...GALLERY_LENGTHS[f.len]);
        }
        if (f.lang) {
          where.push("lower(json_extract(data, '$.lang')) = ?");
          args.push(f.lang);
        }
        if (f.open) where.push("json_extract(data, '$.dl') = 1 AND json_extract(data, '$.reuse') = 1");
        if (f.q) {
          where.push('instr(hay, ?) > 0');
          args.push(f.q);
        }
        // Keyset paging. Newest first: the cursor is "<at>.<id>" of the last entry sent; by length it is "<count>.<at>.<id>".
        const byCount = f.sort !== 'new';
        const cursor = byCount
          ? f.cursor.match(/^(\d{1,7})\.(\d{1,15})\.([a-z2-9]{9})$/)
          : f.cursor.match(/^()(\d{1,15})\.([a-z2-9]{9})$/);
        if (cursor) {
          const later = '(at < ? OR (at = ? AND id < ?))';
          const at = Number(cursor[2]);
          if (byCount) {
            where.push(`(${cnt} ${f.sort === 'most' ? '<' : '>'} ? OR (${cnt} = ? AND ${later}))`);
            args.push(Number(cursor[1]), Number(cursor[1]), at, at, cursor[3]);
          } else {
            where.push(later);
            args.push(at, at, cursor[3]);
          }
        }
        const order = byCount ? `${cnt} ${f.sort === 'most' ? 'DESC' : 'ASC'}, at DESC, id DESC` : 'at DESC, id DESC';
        const rows = storage.sql
          .exec(
            `SELECT id, at, data FROM entries WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${GALLERY_PAGE + 1}`,
            ...args
          )
          .toArray();
        const more = rows.length > GALLERY_PAGE;
        const page = rows.slice(0, GALLERY_PAGE);
        const items = page.map(row => JSON.parse(row.data));
        const last = page[page.length - 1];
        const lastCount = last ? Number(JSON.parse(last.data).count) || 0 : 0;
        return json({
          items,
          cursor: more && last ? (byCount ? `${lastCount}.${last.at}.${last.id}` : `${last.at}.${last.id}`) : null,
        });
      }
      default:
        return json({ error: 'Not found' }, 404);
    }
  }
}

// WebRTC servers for picture downloads and direct links. Set TURN_URLS (comma separated), TURN_USERNAME and TURN_CREDENTIAL to add
// a TURN relay for school networks that block direct connections; without them only STUN is used (STUN_URLS, see below).
const DEFAULT_STUN = 'stun:stun.cloudflare.com:3478';

function iceServers(env) {
  // STUN_URLS: comma-separated stun: addresses, or "none". Default: Cloudflare's public STUN server (the hosted site already
  // runs on Cloudflare, so no other company is involved). On one Wi-Fi network phones connect without STUN at all.
  const stunSetting = String(env.STUN_URLS ?? '').trim();
  const stun =
    stunSetting.toLowerCase() === 'none'
      ? []
      : (stunSetting || DEFAULT_STUN)
          .split(',')
          .map(item => item.trim())
          .filter(item => /^stuns?:[^\s]+$/.test(item))
          .slice(0, 4);
  const list = stun.length ? [{ urls: stun }] : [];
  const urls = String(env.TURN_URLS || '')
    .split(',')
    .map(item => item.trim())
    .filter(item => /^turns?:/.test(item));
  if (urls.length)
    list.push({ urls, username: String(env.TURN_USERNAME || ''), credential: String(env.TURN_CREDENTIAL || '') });
  return list;
}

// SkimQuiz hub: a relay plus a tiny leaderboard. It never reads the quiz, answers or timers.
// host -> all players (or one player via "to"); player -> host. Quiz .md stays in the host's browser.
// The only thing it stores is a leaderboard of nicknames and points (live rooms: sent by the host; homework: posted by
// each student). Nothing else about a player is kept.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/health') return json({ ok: true, service: 'skimquiz-hub' });
    // Reads (leaderboards, shared quizzes, gallery) per network address: 1,500 a minute (READ_RATE), enough for a whole school behind one
    // address watching leaderboards, and it stops
    // a script from hammering the Durable Objects. Blocking before the Worker runs (so the request does not count at all) needs a
    // Cloudflare rate limiting rule on your own domain: see docs/SELF-HOSTING.md.
    if (
      request.method === 'GET' &&
      url.pathname.startsWith('/api/') &&
      !(await rateOk(env.READ_RATE, `read:${clientIp(request)}`, true))
    )
      return json({ error: 'Too many requests from this network. Wait a minute.' }, 429);
    if (url.pathname === '/api/ice')
      return new Response(JSON.stringify({ iceServers: iceServers(env) }), {
        headers: { 'content-type': 'application/json', 'cache-control': 'private, max-age=3600' },
      });
    if (
      url.pathname === '/api/gallery' ||
      url.pathname.startsWith('/api/gallery/') ||
      url.pathname.startsWith('/api/share') ||
      url.pathname.startsWith('/api/admin/')
    )
      return shareApi(request, env, url);
    const board = url.pathname.match(/^\/api\/board\/([A-Z0-9]{4,8})$/);
    if (board) return env.HUB.get(env.HUB.idFromName(board[1])).fetch(request);
    const hw = url.pathname.match(/^\/api\/hw\/([\w-]{4,40})$/);
    if (hw) {
      if (request.method !== 'GET' && !(await rateOk(env.HW_RATE, `hw:${clientIp(request)}`, true)))
        return json({ error: 'Too many requests from this network. Try again in a minute.' }, 429);
      return env.HUB.get(env.HUB.idFromName(`hw:${hw[1]}`)).fetch(request);
    }
    // The live game's saved copy (sealed in the teacher's browser with a key only the teacher has): GET/PUT with the room's host token.
    const snap = url.pathname.match(/^\/room\/([A-Z0-9]{4,8})\/snap$/);
    if (snap) {
      if (!(await rateOk(env.HW_RATE, `snap:${clientIp(request)}`, true)))
        return json({ error: 'Too many requests from this network. Try again in a minute.' }, 429);
      return env.HUB.get(env.HUB.idFromName(snap[1])).fetch(request);
    }
    const m = url.pathname.match(/^\/room\/([A-Z0-9]{4,8})$/);
    if (m) {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket only', { status: 426 });
      // Browsers always send Origin on a WebSocket: another site cannot open rooms from its own pages.
      const origin = request.headers.get('Origin');
      if (origin) {
        try {
          if (new URL(origin).host !== url.host) return new Response('Forbidden origin', { status: 403 });
        } catch {
          return new Response('Forbidden origin', { status: 403 });
        }
      }
      if (url.searchParams.get('role') === 'host' && !(await rateOk(env.HUB_RATE, `host:${clientIp(request)}`, true)))
        return new Response('Too many rooms from this network', { status: 429 });
      return env.HUB.get(env.HUB.idFromName(m[1])).fetch(request);
    }
    return withSec(await env.ASSETS.fetch(request), url.host);
  },
};

export class Hub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.joins = new Map(); // network address -> recent join times (memory only; a restart simply resets it)
  }

  joinAllowed(ip) {
    const now = Date.now();
    const recent = (this.joins.get(ip) || []).filter(time => now - time < 60000);
    if (recent.length >= JOINS_PER_IP_MIN) {
      this.joins.set(ip, recent);
      return false;
    }
    recent.push(now);
    this.joins.set(ip, recent);
    if (this.joins.size > 2000) this.joins.clear();
    return true;
  }

  // Accepts the socket only to tell the player why they cannot join (a refused upgrade gives the browser no reason).
  deny(why, message) {
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    server.send(JSON.stringify({ t: 'denied', why, message }));
    server.close(4000 + ({ key: 1, locked: 2, kicked: 3, full: 4 }[why] || 9), why);
    return new Response(null, { status: 101, webSocket: client });
  }

  // Point-in-time recovery, reached only through /api/admin/restore (the public routes never send this path to an object).
  async restoreTo(request) {
    const { at } = await request.json();
    try {
      const bookmark = await this.ctx.storage.getBookmarkForTime(at);
      await this.ctx.storage.onNextSessionRestoreBookmark(bookmark);
    } catch (error) {
      return json(
        {
          error: `This storage cannot be restored here (${error.message}). Point-in-time recovery works on Cloudflare, not in local dev.`,
        },
        501
      );
    }
    setTimeout(() => this.ctx.abort('restoring'), 0); // restart the object so the restore takes effect
    return json({
      ok: true,
      restoredTo: new Date(at).toISOString(),
      note: 'The object restarts with its data as it was at that time.',
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/__restore' && url.host === 'share.internal') return this.restoreTo(request);
    if (url.pathname.startsWith('/api/')) return this.boardRequest(request, url.pathname.startsWith('/api/hw/'));
    if (url.pathname.endsWith('/snap')) return this.snapRequest(request);
    const q = url.searchParams;
    const isHost = q.get('role') === 'host';
    const storage = this.ctx.storage;
    let id = '',
      name = '',
      rkey = '';
    if (isHost) {
      const token = (q.get('token') || '').slice(0, 80);
      if (token.length < 8) return new Response('Bad token', { status: 400 });
      const now = Date.now();
      const kept = await storage.get('expires');
      const live = kept > now;
      // While a room is open its code belongs to the host that opened it, connected or not: nobody can take it over when the
      // teacher's connection drops. The code is free again only when the room expires.
      if (live && !safeEqual(token, String((await this.sget('token')) || '')))
        return new Response('Room code in use', { status: 409 });
      if (!live) {
        // The host chooses when the room closes (5 minutes to 3 days from now; 6 hours if none is given). Fixed when the room is
        // first opened, so reconnecting never extends it.
        const asked = Number(q.get('expires'));
        const expires = Math.min(
          now + ROOM_MAX_MS,
          Math.max(now + ROOM_MIN_MS, Number.isFinite(asked) && asked > 0 ? asked : now + ROOM_DEFAULT_MS)
        );
        await storage.delete(['board', 'boardUntil', 'banned', 'locked', 'joinHash', 'snap']); // a new room starts clean
        await this.sput('token', token);
        await storage.put('expires', expires);
        const jh = q.get('jh') || '';
        if (isHex64(jh)) await storage.put('joinHash', jh);
        await storage.setAlarm(expires);
      }
      for (const old of this.ctx.getWebSockets('host')) {
        try {
          old.send('{"t":"moved"}');
        } catch {
          /* closing */
        }
        old.close(1000, 'replaced');
      }
    } else {
      if (!this.ctx.getWebSockets('host').length) return new Response('No live room', { status: 404 });
      if (!this.joinAllowed(request.headers.get('cf-connecting-ip') || 'unknown'))
        return new Response('Too many joins', { status: 429 });
      // An encrypted room only lets in players who hold the join link: they send a value derived from its key (`jp`), and the hub
      // compares its hash with the one the host gave. Someone who only guessed or saw the code never reaches the teacher's screen.
      const joinHash = await storage.get('joinHash');
      if (joinHash && !safeEqual(await sha256(q.get('jp') || ''), joinHash))
        return this.deny(
          'key',
          'This room is encrypted. Open the full join link from the host (or scan the QR code); the code alone is not enough.'
        );
      const roomToken = await this.sget('token');
      const wanted = q.get('pid') || '';
      const givenKey = q.get('rkey') || '';
      const validPid = /^[a-f0-9-]{8,16}$/.test(wanted) && wanted !== 'host' && wanted !== 'player';
      const rejoin = validPid && roomToken && safeEqual(givenKey, await playerRejoinKey(roomToken, wanted));
      const banned = (await storage.get('banned')) || [];
      if (rejoin && banned.includes(wanted)) return this.deny('kicked', 'The host removed you from this room.');
      if (!rejoin && (await storage.get('locked')))
        return this.deny('locked', 'The host has locked this room. Ask them to unlock it.');
      const existing = rejoin ? this.ctx.getWebSockets(wanted) : [];
      if (!existing.length && this.ctx.getWebSockets('player').length >= ROOM_PLAYERS_MAX)
        return this.deny('full', 'This room is full.');
      id = rejoin ? wanted : crypto.randomUUID().slice(0, 8);
      rkey = roomToken ? await playerRejoinKey(roomToken, id) : '';
      for (const old of existing) old.close(1000, 'replaced');
      name =
        (q.get('name') || '')
          .replace(/[<>\u0000-\u001f]/g, '')
          .trim()
          .slice(0, 24) || 'Player';
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, isHost ? ['host'] : ['player', id]);
    server.serializeAttachment({ id, name });
    if (!isHost) {
      server.send(JSON.stringify({ t: 'hello', id, rkey }));
      this.toHost({ t: 'join', id, name });
    } else {
      // A teacher who comes back (reloaded tab, woken laptop, another device) is told who is still connected, and the players
      // that the teacher is back.
      for (const p of this.ctx.getWebSockets('player')) {
        try {
          const info = p.deserializeAttachment() || {};
          if (!info.kicked && info.id)
            server.send(JSON.stringify({ t: 'join', id: info.id, name: info.name || 'Player' }));
          p.send('{"t":"hoston"}');
        } catch {
          /* closing */
        }
      }
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  // GET/PUT /room/CODE/snap with header x-host-token. The body is a sealed string made in the teacher's browser with a key the
  // server never sees, kept (AES-GCM again with DATA_KEY when set) until the room closes. 1.5 MB at most.
  async snapRequest(request) {
    const storage = this.ctx.storage;
    const token = String((await this.sget('token')) || '');
    if (!((await storage.get('expires')) > Date.now()) || !token) return json({ error: 'No live room' }, 404);
    if (!safeEqual(request.headers.get('x-host-token') || '', token)) return json({ error: 'Not your room' }, 403);
    if (request.method === 'GET') {
      const d = await this.sget('snap');
      return d ? json({ d }) : json({ error: 'Nothing saved' }, 404);
    }
    if (request.method !== 'PUT') return json({ error: 'Method not allowed' }, 405);
    const text = await request.text();
    if (!text || text.length > 1_500_000 || !/^[A-Za-z0-9+/=_-]+$/.test(text))
      return json({ error: 'Bad snapshot' }, 400);
    await this.sput('snap', text);
    return json({ ok: true });
  }

  // Storage of anything personal (leaderboards, homework settings with answer keys and class-list code hashes, the host token) is
  // AES-GCM encrypted with the DATA_KEY secret when it is set (`npx wrangler secret put DATA_KEY`), so the data at rest, in backups or
  // in the dashboard is unreadable without it. Values written before DATA_KEY was set are still read.
  async dataKey() {
    if (this.dk !== undefined) return this.dk;
    const secret = this.env?.DATA_KEY;
    this.dk = secret
      ? await crypto.subtle.importKey(
          'raw',
          await crypto.subtle.digest('SHA-256', enc.encode(`skimquiz-data:${secret}`)),
          'AES-GCM',
          false,
          ['encrypt', 'decrypt']
        )
      : null;
    return this.dk;
  }
  async sget(name) {
    const value = await this.ctx.storage.get(name);
    if (!value || typeof value !== 'object' || typeof value.sealed !== 'string') return value;
    const key = await this.dataKey();
    if (!key) return undefined;
    try {
      const raw = Uint8Array.from(atob(value.sealed), c => c.charCodeAt(0));
      return JSON.parse(
        new TextDecoder().decode(
          await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, key, raw.slice(12))
        )
      );
    } catch {
      return undefined;
    } // DATA_KEY was changed: the old value cannot be read
  }
  async sput(name, value) {
    const key = await this.dataKey();
    if (!key) return this.ctx.storage.put(name, value);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = new Uint8Array(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(value)))
    );
    const out = new Uint8Array(12 + cipher.length);
    out.set(iv);
    out.set(cipher, 12);
    let bin = '';
    for (let i = 0; i < out.length; i += 0x8000) bin += String.fromCharCode(...out.subarray(i, i + 0x8000));
    return this.ctx.storage.put(name, { sealed: btoa(bin) });
  }

  // Leaderboard: GET returns {rows: [{k, n, s, t, sid?}], until} best first.
  // Homework (`hw:ID`) also has:
  //   PUT   {del, due, practice, proof?, n?, roster?, key?}  the teacher registers the homework once (del = SHA-256 of the teacher token;
  //                                                         roster = {studentId: PBKDF2 code key} with rv: 2 (stored as codeSeal),
  //                                                         or {studentId: SHA-256("ID:studentId:CODE")} from older versions; key = answer key)
  //   POST  {check: 1, sid?, code?, k?}                     a student checks their class code before playing
  //   POST  {k | sid+code, n, s, r?, p?, b?}                a result (ungraded homework: points worked out by the student's browser)
  //   POST  {k | sid+code, n, a: [answers], p}             graded homework: the server marks the answers with the teacher's points rule
  //   GET   ?answers=1                                     graded homework, after the due date: right answers and explanations
  //   PATCH {stop: 1}                                       teacher (header x-delete-token): close the homework now
  //   DELETE                                                teacher (header x-delete-token): wipe the results
  async boardRequest(request, homework) {
    const storage = this.ctx.storage;
    const url = new URL(request.url);
    const rows = (await this.sget('board')) || [];
    const until = (await storage.get('boardUntil')) || 0;
    const cfg = homework ? await this.sget('cfg') : null;
    const hwId = homework ? url.pathname.split('/').pop() : '';
    const teacher = async () =>
      Boolean(cfg && safeEqual(await sha256(request.headers.get('x-delete-token') || ''), cfg.del));
    if (request.method === 'GET') {
      if (!rows.length && !homework) return json({ error: 'No leaderboard' }, 404);
      if (homework && url.searchParams.get('answers') === '1') {
        if (!cfg?.key) return json({ error: 'This homework is not graded by the server.' }, 404);
        if (Date.now() <= cfg.due && !(await teacher()))
          return json({ error: 'The answers are shown after the due date.', due: cfg.due }, 403);
        return json({
          answers: cfg.key.q.map(item =>
            item.t === 't' ? { t: 't', d: item.d } : item.t === 'c' ? { t: 'c', c: item.c } : { t: item.t, d: item.d }
          ),
          e: cfg.key.e || [],
        });
      }
      // Per-question marks (r) are for the teacher only; classmates see points (and a nickname or class-list id).
      const full = homework && (await teacher());
      const out = full ? rows : rows.map(({ r, o, ...row }) => row);
      const devices = full && cfg?.roster ? (cfg.lock ? (await this.sget('devices')) || {} : {}) : null;
      return json({
        rows: out,
        until,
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
        ...(devices
          ? {
              devices: Object.fromEntries(
                Object.entries(devices).map(([id, dev]) => [id, { tag: dev.tag, at: dev.at }])
              ),
              flags: (await this.sget('flags')) || [],
            }
          : {}),
      });
    }
    if (!homework) return json({ error: 'Method not allowed' }, 405);
    const text = await request.text();
    if (text.length > (request.method === 'PUT' ? HW_PUT_MAX : BOARD_BODY_MAX))
      return json({ error: 'Too large' }, 413);
    let d = {};
    if (text) {
      try {
        d = JSON.parse(text);
      } catch {
        return json({ error: 'Bad JSON' }, 400);
      }
    }

    if (request.method === 'PUT') {
      const now = Date.now();
      if (!isHex64(d.del) || !Number.isFinite(d.due) || d.due < now - 60000 || d.due > now + HW_MAX_DUE_MS + 3600000)
        return json({ error: 'Bad homework details' }, 400);
      if (cfg && !safeEqual(d.del, cfg.del)) return json({ error: 'This homework is already registered.' }, 409);
      let roster = cleanRoster(d.roster);
      if (d.roster && !roster) return json({ error: 'Bad class list' }, 400);
      if (roster && d.rv === 2)
        roster = Object.fromEntries(
          await Promise.all(Object.entries(roster).map(async ([id, ck]) => [id, await codeSeal(this.env, ck)]))
        );
      const key = cleanAnswerKey(d.key);
      if (d.key && !key) return json({ error: 'Bad answer key' }, 400);
      const next = {
        del: d.del,
        due: Math.round(d.due),
        open: Number.isFinite(d.open) && d.open > now - 86400000 && d.open < d.due - 60000 ? Math.round(d.open) : 0,
        practice: d.practice === true,
        proof: isHex64(d.proof) ? d.proof : '',
        n: Math.max(0, Math.min(200, Number.parseInt(d.n, 10) || 0)),
        ...(roster ? { roster } : {}),
        ...(key ? { key } : {}),
        ...(roster && d.lock === true ? { lock: true } : {}),
      };
      await this.sput('cfg', next);
      const keep = next.due + HW_KEEP_AFTER_DUE_MS;
      await storage.put('boardUntil', keep);
      await storage.setAlarm(keep);
      return json({ ok: true, until: keep });
    }
    if (request.method === 'DELETE') {
      if (!cfg)
        return json(
          { error: 'This leaderboard has no teacher key; it is deleted automatically when it expires.' },
          403
        );
      if (!(await teacher()))
        return json({ error: 'Only the teacher who assigned this homework can delete its results.' }, 403);
      await storage.deleteAll();
      return json({ ok: true });
    }
    if (request.method === 'PATCH') {
      if (!(await teacher())) return json({ error: 'Only the teacher who assigned this homework can stop it.' }, 403);
      if (d.stop) {
        cfg.due = Math.min(cfg.due, Date.now() - 1); // -1: "stopped" means already past the due time, even within the same millisecond
        await this.sput('cfg', cfg);
      }
      // The teacher marks an open answer in graded homework: right adds the question's points, wrong takes them back if given.
      if (
        d.mark &&
        typeof d.mark.k === 'string' &&
        Number.isInteger(d.mark.i) &&
        cfg.key?.q?.[d.mark.i]?.t === 'u' &&
        cfg.key.q[d.mark.i].open
      ) {
        const rows = (await this.sget('board')) || [];
        const row = rows.find(item => item.k === d.mark.k);
        if (!row || typeof row.o?.[d.mark.i] !== 'string' || typeof row.r !== 'string')
          return json({ error: 'That answer was not found.' }, 404);
        const was = row.r[d.mark.i];
        const now = d.mark.ok ? '1' : '0';
        const points = cfg.key.pts?.correct || 0;
        row.s = Math.max(
          0,
          row.s + (now === '1' && was !== '1' ? points : 0) - (now === '0' && was === '1' ? points : 0)
        );
        row.r = row.r.slice(0, d.mark.i) + now + row.r.slice(d.mark.i + 1);
        rows.sort((a, b) => b.s - a.s || String(a.n).localeCompare(String(b.n)));
        await this.sput('board', rows);
        return json({ ok: true, s: row.s, r: row.r });
      }

      if (typeof d.reset === 'string' && /^[a-z0-9]{6}$/.test(d.reset)) {
        // The teacher frees a student's lock (new phone, cleared browser): the next browser they use becomes theirs.
        const devices = (await this.sget('devices')) || {};
        delete devices[d.reset];
        await this.sput('devices', devices);
        await this.sput(
          'flags',
          ((await this.sget('flags')) || []).filter(
            flag => flag.sid !== d.reset && !(flag.sids || []).includes(d.reset)
          )
        );
        const nonces = (await storage.get('nonces')) || {};
        delete nonces[d.reset];
        await storage.put('nonces', nonces);
      }
      return json({ ok: true, due: cfg.due });
    }
    if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

    // Only homework a teacher registered (PUT) takes results; otherwise anyone could create unlimited boards under made-up ids.
    // Boards that already have rows (made before registration existed) keep working until they expire.
    if (!cfg && !rows.length)
      return json(
        {
          error:
            'This homework is not connected to the server yet. Ask your teacher to open it once while online, then try again.',
          unregistered: true,
        },
        404
      );
    // Who is this? A class-list student (id + their personal code), or a device id with a nickname.
    let k = '';
    let sid = '';
    if (cfg?.roster) {
      sid = String(d.sid || '');
      const hash = /^[a-z0-9]{6}$/.test(sid) ? cfg.roster[sid] : '';
      if (!hash) return json({ error: 'That name is not on this class list.' }, 403);
      const now = Date.now();
      let salt = await storage.get('salt');
      if (!salt) {
        salt = hex(crypto.getRandomValues(new Uint8Array(16)));
        await storage.put('salt', salt);
      }
      const net = (await sha256(`wrong:${salt}:${request.headers.get('cf-connecting-ip') || 'unknown'}`)).slice(0, 12);
      const wrong = (await storage.get('wrong')) || {};
      const mine = (wrong[sid] || []).filter(w => now - w.t < 3600 * 1000);
      if (
        mine.filter(w => w.n === net && now - w.t < WRONG_WINDOW_MS).length >= WRONG_PER_NETWORK ||
        mine.length >= WRONG_PER_STUDENT_HOUR
      ) {
        return json({ error: 'Too many wrong codes for this name. Wait 15 minutes, or ask your teacher.' }, 429);
      }
      const given = String(d.code || '');
      if (hash.startsWith('p2')) {
        if (!codeKeyOk(given))
          return json(
            { error: 'Reload the page: this homework needs the newest version of SkimQuiz.', reload: true },
            409
          );
        if (hash.startsWith('p2k:') && !this.env?.DATA_KEY)
          return json(
            { error: 'The server lost its DATA_KEY secret, so codes cannot be checked. Tell your teacher.' },
            500
          );
      }
      const codeOk = hash.startsWith('p2')
        ? safeEqual(await codeSeal(this.env, given), hash)
        : safeEqual(await sha256(`${hwId}:${sid}:${given.toUpperCase()}`), hash);
      if (!codeOk) {
        mine.push({ t: now, n: net });
        wrong[sid] = mine.slice(-WRONG_PER_STUDENT_HOUR);
        await storage.put('wrong', wrong);
        if (mine.length === WRONG_PER_NETWORK) {
          const flags = (await this.sget('flags')) || [];
          flags.push({ t: 'guessing', sid, at: now });
          await this.sput('flags', flags.slice(-FLAGS_MAX));
        }
        return json({ error: 'That code does not match this name. Check the code your teacher gave you.' }, 403);
      }
      k = `roster-${sid}`;
    } else {
      if (typeof d?.k !== 'string' || !/^[\w-]{8,40}$/.test(d.k)) return json({ error: 'Bad id' }, 400);
      k = d.k;
    }
    if (cfg) {
      if (Date.now() > cfg.due + HW_GRACE_MS) return json({ error: 'This homework is closed.' }, 403);
      if (cfg.proof && !safeEqual(await sha256(String(d.p || '')), cfg.proof))
        return json({ error: 'Open the homework link from your teacher.' }, 403);
      if (cfg.open && Date.now() < cfg.open - HW_OPEN_EARLY_MS)
        return json({ error: 'This homework has not opened yet.', opens: cfg.open }, 403);
    }
    const found = rows.find(row => row.k === k);
    // Progress during a run (class-list students): a sealed, compressed blob made in the student's browser with a key the server
    // never sees, so a dropped connection or a closed tab loses nothing and the student can carry on here or on another device.
    // One small value per student, overwritten each time, and deleted when they hand in.
    if (d.op === 'progress' || d.op === 'progress-get') {
      if (!sid) return json({ error: 'Progress is kept for class-list homework only.' }, 400);
      const progKey = `prog:${sid}`;
      if (found && !cfg?.practice) {
        await storage.delete(progKey);
        return json({ ok: true, submitted: true });
      }
      if (d.op === 'progress-get') return json({ ok: true, d: (await storage.get(progKey))?.d || null });
      if (typeof d.d !== 'string' || d.d.length > PROGRESS_MAX || !/^[A-Za-z0-9_-]+$/.test(d.d))
        return json({ error: 'Bad progress' }, 400);
      await storage.put(progKey, { d: d.d, t: Date.now() });
      return json({ ok: true });
    }
    if (cfg?.lock && sid) {
      const devices = (await this.sget('devices')) || {};
      const nonces = (await storage.get('nonces')) || {};
      const addFlag = async flag => {
        const flags = (await this.sget('flags')) || [];
        if (
          !flags.some(
            f =>
              f.t === flag.t && f.sid === flag.sid && JSON.stringify(f.sids || []) === JSON.stringify(flag.sids || [])
          )
        )
          flags.push({ ...flag, at: Date.now() });
        else
          flags.forEach(f => {
            if (f.t === flag.t && f.sid === flag.sid) {
              f.at = Date.now();
              f.n = (f.n || 1) + 1;
            }
          });
        await this.sput('flags', flags.slice(-FLAGS_MAX));
      };
      if (d.check) {
        if (!devicePubOk(d.pub))
          return json({ error: 'This browser cannot lock homework to itself. Update it or use another browser.' }, 400);
        const mine = devices[sid];
        const other = Boolean(mine && mine.pub !== d.pub);
        if (other) await addFlag({ t: 'other', sid }); // allowed, and shown to the teacher
        // One browser used for two students is allowed (siblings share phones) but shown to the teacher, whether it is this
        // student's first device or a later one.
        const others = Object.entries(devices)
          .filter(([who, dev]) => who !== sid && dev.pub === d.pub)
          .map(([who]) => who);
        if (!mine) {
          devices[sid] = { pub: d.pub, tag: await deviceTag(d.pub), at: Date.now() };
          await this.sput('devices', devices);
        }
        if (others.length) await addFlag({ t: 'shared', sids: [...others, sid].sort() });
        const ch = hex(crypto.getRandomValues(new Uint8Array(16)));
        nonces[sid] = { ch, exp: Date.now() + DEVICE_CHALLENGE_MS, pub: d.pub }; // the browser that started this run signs its hand-in
        await storage.put('nonces', nonces);
        return json({
          ok: true,
          submitted: Boolean(found) && !cfg.practice,
          graded: Boolean(cfg.key),
          ch,
          tag: devices[sid].tag,
          ...(other ? { other: true } : {}),
        });
      }
      const pending = nonces[sid];
      const dev = devices[sid];
      const signer = pending?.pub || dev?.pub;
      if (
        !signer ||
        !pending ||
        pending.exp < Date.now() ||
        pending.ch !== d.ch ||
        !(await deviceVerify(signer, String(d.sig || ''), challengeText(hwId, sid, pending.ch)))
      ) {
        await addFlag({ t: 'unsigned', sid }); // accepted, and shown to the teacher
      }
      if (pending) {
        delete nonces[sid];
        await storage.put('nonces', nonces);
      } // single use
    }
    if (d.check) return json({ ok: true, submitted: Boolean(found) && !cfg?.practice, graded: Boolean(cfg?.key) });

    let score;
    let marks;
    let result = null;
    if (cfg?.key) {
      // Graded: the student's own points are ignored; the server marks the answers.
      if (!Array.isArray(d.a) || d.a.length > 200) return json({ error: 'Send your answers.' }, 400);
      result = gradeAnswers(cfg.key, d.a);
      score = result.s;
      marks = result.r;
    } else {
      score = boardScore(d.s);
      marks = boardMarks(d.r);
    }
    const name = sid ? '' : boardName(d.n);
    if (!found) {
      if (rows.length >= BOARD_MAX) return json({ error: 'Leaderboard full' }, 403);
      if (!sid) {
        // Class-list students are already checked by their code; anonymous rows are limited per network.
        // Salted with a random value kept only in this homework's storage, so the stored hash cannot be turned back into an address.
        let salt = await storage.get('salt');
        if (!salt) {
          salt = hex(crypto.getRandomValues(new Uint8Array(16)));
          await storage.put('salt', salt);
        }
        const ip = (await sha256(`hwip:${salt}:${request.headers.get('cf-connecting-ip') || 'unknown'}`)).slice(0, 16);
        const perIp = (await storage.get('perIp')) || {};
        if ((perIp[ip] || 0) >= HW_ROWS_PER_IP) return json({ error: 'Too many results from this network.' }, 429);
        perIp[ip] = (perIp[ip] || 0) + 1;
        await storage.put('perIp', perIp);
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
      if (sid) await storage.delete(`prog:${sid}`); // handed in: the saved progress is no longer needed
    } else if (cfg?.key && !cfg.practice) {
      return json({ error: 'You already handed in this homework.', submitted: true, s: found.s }, 409);
    } else if ((cfg?.key || d.b === 1) && (!cfg || cfg.practice) && score > found.s) {
      // Unlimited practice keeps the best score. Ignored for normal homework, so a score cannot be raised later.
      Object.assign(found, { s: score, t: Date.now(), ...(sid ? {} : { n: name }), ...(marks ? { r: marks } : {}) });
    }
    rows.sort((a, b) => b.s - a.s || String(a.n).localeCompare(String(b.n)));
    await this.saveBoard(rows);
    return json({
      ok: true,
      rows: rows.map(({ r, o, ...row }) => row),
      until: (await storage.get('boardUntil')) || 0,
      ...(result ? { result } : {}),
    });
  }

  async saveBoard(rows) {
    await this.sput('board', rows);
    if (!(await this.ctx.storage.get('boardUntil'))) {
      const until = Date.now() + BOARD_KEEP_MS;
      await this.ctx.storage.put('boardUntil', until);
      if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(until);
    }
  }

  toHost(obj) {
    const text = JSON.stringify(obj);
    for (const ws of this.ctx.getWebSockets('host')) ws.send(text);
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 12000) return;
    let d;
    try {
      d = JSON.parse(raw);
    } catch {
      return;
    }
    const [role] = this.ctx.getTags(ws);
    if (role === 'player') {
      // Every incoming message is billed, so a connection that floods the room is closed.
      const info = ws.deserializeAttachment();
      if (info.kicked) return;
      const now = Date.now();
      const recent = (info.recent || []).filter(time => now - time < 5000);
      recent.push(now);
      const total = (info.total || 0) + 1;
      if (total > PLAYER_MSG_MAX || recent.length > PLAYER_BURST_MAX) return ws.close(1008, 'Too many messages');
      ws.serializeAttachment({ ...info, recent, total });
      return this.toHost({ t: 'p', id: info.id, d });
    }
    if (d.deleteBoard) {
      await this.ctx.storage.delete(['board', 'boardUntil']);
      return;
    }
    if (typeof d.kick === 'string' && /^[a-f0-9-]{8,16}$/.test(d.kick)) {
      const banned = (await this.ctx.storage.get('banned')) || [];
      if (!banned.includes(d.kick)) await this.ctx.storage.put('banned', [...banned, d.kick].slice(-BANNED_MAX));
      for (const p of this.ctx.getWebSockets(d.kick)) {
        try {
          p.serializeAttachment({ ...p.deserializeAttachment(), kicked: true }); // anything it still sends is dropped
          p.send(JSON.stringify({ t: 'denied', why: 'kicked', message: 'The host removed you from this room.' }));
          p.close(4003, 'kicked');
        } catch {
          /* already closed */
        }
      }
      return;
    }
    if (typeof d.lock === 'boolean') {
      await this.ctx.storage.put('locked', d.lock);
      return;
    }
    if (Array.isArray(d.board)) {
      // The host's leaderboard: nicknames and points only, in the clear (everything else the host sends is sealed).
      const rows = d.board
        .slice(0, 100)
        .map((row, i) => ({ k: String(i), n: boardName(row?.n), s: boardScore(row?.s) }))
        .sort((a, b) => b.s - a.s);
      return this.saveBoard(rows);
    }
    const tag = typeof d.to === 'string' && d.to !== 'host' ? d.to : 'player';
    const out = JSON.stringify({ t: 'h', d: d.d });
    for (const p of this.ctx.getWebSockets(tag)) p.send(out);
  }

  webSocketClose(ws) {
    const [role] = this.ctx.getTags(ws);
    if (role === 'player') {
      const { id, kicked } = ws.deserializeAttachment();
      if (kicked) return;
      if (!this.ctx.getWebSockets(id).some(other => other !== ws)) this.toHost({ t: 'leave', id });
    } else for (const p of this.ctx.getWebSockets('player')) p.send('{"t":"hostoff"}');
  }

  webSocketError(ws) {
    try {
      ws.close(1011, 'error');
    } catch {
      /* already closed */
    }
  }

  async alarm() {
    const storage = this.ctx.storage;
    const expires = await storage.get('expires');
    if (!expires || expires <= Date.now() + 1000) {
      for (const ws of this.ctx.getWebSockets()) ws.close(1000, 'Room expired');
      await storage.delete(['token', 'expires', 'banned', 'locked', 'joinHash', 'snap']);
    }
    // The room closes at its expiry, but the leaderboard stays readable until its own date.
    const keep = await storage.get('boardUntil');
    const next = Math.max(keep || 0, (await storage.get('expires')) || 0);
    if (next > Date.now() + 1000) {
      await storage.setAlarm(next);
      return;
    }
    await storage.deleteAll();
  }
}
