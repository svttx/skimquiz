/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

const DB_NAME = 'skimquiz-local';
const DB_VERSION = 2;
const STORE_NAME = 'quizzes';
const MEDIA_STORE = 'media';
const EXAMPLE_MARKDOWN = `---
title: Quick science check
description: A tiny sample quiz to show the Markdown format.
seconds_per_question: 20
shuffle_questions: false
---

## What is the chemical symbol for water?
- [ ] CO2
- [x] H2O
- [ ] O2
- [ ] NaCl
> Explanation: A water molecule contains two hydrogen atoms and one oxygen atom.

## Which planet is closest to the Sun?
- [x] Mercury
- [ ] Venus
- [ ] Earth
- [ ] Mars
> Explanation: Mercury is the innermost planet in the Solar System.

## How many sides does a hexagon have?
- [ ] Five
- [x] Six
- [ ] Seven
- [ ] Eight
`;

const state = {
  view: 'dashboard',
  db: null,
  quizzes: [],
  editingId: null,
  dirty: false,
  trail: [],
  editorReturn: null,
  leave: null,
  skipTrail: false,
  currentQuiz: null,
  localRun: null,
  localTimer: null,
  host: null,
  player: null,
  playerTimer: null,
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const escapeHTML = value =>
  String(value ?? '').replace(
    /[&<>"']/g,
    char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
  );
// Light maths and chemistry formatting for question text, options and explanations (the text is escaped first, so nothing else can
// become markup): x^2, x^{n+1}, 10^-3, H_2O, a_{n}, -> → , <= ≤ , >= ≥ , != ≠ , +- ± , sqrt(…) √(…). Typed answers ignore these
// marks when checking (normText), so a student who types H2O or H₂O is right either way.
const RICH_HINT = /[_^]|-&gt;|&lt;=|&gt;=|!=|\+-|sqrt\(/;
function richText(value) {
  let s = escapeHTML(value);
  if (!RICH_HINT.test(s)) return s;
  s = s.replace(/\^\{([^{}<>]{1,24})\}/g, '<sup>$1</sup>').replace(/_\{([^{}<>]{1,24})\}/g, '<sub>$1</sub>');
  s = s.replace(/([A-Za-z0-9)\]])\^(-?\d{1,4}|[A-Za-z])(?![A-Za-z0-9])/g, '$1<sup>$2</sup>');
  s = s.replace(/([A-Za-z)\]])_(\d{1,3})(?!\d)/g, '$1<sub>$2</sub>');
  return s
    .replace(/-&gt;/g, '→')
    .replace(/&lt;=/g, '≤')
    .replace(/&gt;=/g, '≥')
    .replace(/!=/g, '≠')
    .replace(/\+-/g, '±')
    .replace(/\bsqrt\(/g, '√(');
}
const cleanText = value =>
  String(value ?? '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/`(.*?)`/g, '$1')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .trim();
const makeId = () => {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
};

// Reused formatters avoid allocating new Intl.DateTimeFormat objects on every card or poll tick.
const SHORT_DATE_FMT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const DATE_TIME_FMT = new Intl.DateTimeFormat([], { dateStyle: 'medium', timeStyle: 'short' });

const hwGet = (key, fallback) => {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
};
// Homework lists, classes and share keys are teacher data too, so changing them also refreshes the automatic backup.
const BACKED_UP_KEYS = ['skimquiz-homework', 'skimquiz-classes', 'skimquiz-shares'];
const hwSet = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    return false;
  }
  if (BACKED_UP_KEYS.includes(key) && typeof scheduleAutoBackup === 'function') scheduleAutoBackup();
  return true;
};

function getApiBase() {
  return window.location.origin;
}

function getWebSocketUrl(base, path, params = {}) {
  const url = new URL(path, base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

// --- end-to-end encryption & WebRTC helpers shared by live host, live player and homework
const b64 = bytes =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const unb64 = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
const importKey = text => crypto.subtle.importKey('raw', unb64(text), 'AES-GCM', false, ['encrypt', 'decrypt']);
async function seal(key, value) {
  if (!key) return value;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(value)))
  );
  const out = new Uint8Array(12 + cipher.length);
  out.set(iv);
  out.set(cipher, 12);
  return b64(out);
}
async function unseal(key, data) {
  if (!key || typeof data !== 'string') {
    if (key || typeof data === 'string') throw new Error('Encrypted room.');
    return data;
  }
  const raw = unb64(data);
  return JSON.parse(
    new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, key, raw.slice(12)))
  );
}

// WebRTC servers. The server can add a TURN relay (GET /api/ice, set with TURN_URLS in wrangler.jsonc or the environment of
// lan-hub.mjs) for school networks that block direct connections, and picks the STUN server (STUN_URLS). Until that answer
// arrives Cloudflare's public STUN server is used; the hosted site runs on Cloudflare already.
let P2P_ICE = [{ urls: 'stun:stun.cloudflare.com:3478' }];
// Asked once per day at most, and only when a live room opens (ensureHost / ensurePlayer), not on every page load.
const ICE_CACHE_KEY = 'skimquiz-ice';
function loadIceServers() {
  const use = list => {
    if (Array.isArray(list)) P2P_ICE = list.slice(0, 5); // an empty list (STUN_URLS=none) is allowed
  };
  try {
    const cached = JSON.parse(localStorage.getItem(ICE_CACHE_KEY) || 'null');
    if (cached && cached.at > Date.now() - 24 * 3600 * 1000) {
      use(cached.list);
      return;
    }
  } catch {
    /* fetch below */
  }
  fetch(`${getApiBase()}/api/ice`, { cache: 'no-store' })
    .then(r => (r.ok ? r.json() : null))
    .then(data => {
      if (!Array.isArray(data?.iceServers)) return; // no answer: keep the default
      const list = data.iceServers.filter(item => item && (typeof item.urls === 'string' || Array.isArray(item.urls)));
      use(list);
      try {
        localStorage.setItem(ICE_CACHE_KEY, JSON.stringify({ at: Date.now(), list }));
      } catch {
        /* no storage */
      }
    })
    .catch(() => {});
}

// Value a player sends to prove they opened the full join link (the hub only ever sees its hash's hash, never the key).
async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}
const joinProof = keyText => sha256Hex(`skimquiz-join:${keyText}`);
const hwProof = keyText => sha256Hex(`skimquiz-hw:${keyText}`);

// Keeps the screen on while a live room or a homework run is open (a sleeping phone drops the connection). Released on hide.
const wakeState = { want: false, lock: null };
async function keepAwake(on) {
  wakeState.want = on;
  try {
    if (on && !wakeState.lock && navigator.wakeLock && document.visibilityState === 'visible') {
      wakeState.lock = await navigator.wakeLock.request('screen');
      wakeState.lock.addEventListener('release', () => {
        wakeState.lock = null;
      });
    } else if (!on && wakeState.lock) {
      await wakeState.lock.release();
      wakeState.lock = null;
    }
  } catch {
    /* not supported, or battery saver refused */
  }
}
document.addEventListener('visibilitychange', () => {
  if (wakeState.want && document.visibilityState === 'visible') keepAwake(true);
});

// Spreadsheet download (opens in Excel, Google Sheets, Numbers). Cells that start like a formula are prefixed so they stay text.
function downloadCSV(filename, rows) {
  const cell = value => {
    let text = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\n\r;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const body = `\ufeff${rows.map(row => row.map(cell).join(',')).join('\r\n')}\r\n`;
  const url = URL.createObjectURL(new Blob([body], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}
// Excel (.xlsx, js/13-sheets.js, loaded when needed) or CSV. filename ends in .csv; the Excel copy swaps the extension.
async function downloadTable(filename, rows, format = 'xlsx') {
  if (format !== 'xlsx') {
    downloadCSV(filename, rows);
    return;
  }
  try {
    await ensureSheets();
    downloadXLSX(filename.replace(/\.csv$/i, '.xlsx'), rows);
  } catch (error) {
    toast(`Could not make the Excel file (${error.message}). Downloading CSV instead.`, 'error');
    downloadCSV(filename, rows);
  }
}
const P2P_BIG_NOTICE = 20 * 1024 * 1024;
const trimSdp = sdp => {
  let seen = 0;
  return String(sdp)
    .split('\r\n')
    .filter(line => !line.startsWith('a=candidate') || (seen += 1) <= 8)
    .join('\r\n');
};
function iceDone(pc) {
  return new Promise(resolve => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const finish = () => {
      window.clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    const timer = window.setTimeout(finish, 3000);
    pc.addEventListener('icegatheringstatechange', check);
  });
}

const ROOM_MIN_MS = 5 * 60 * 1000;
const ROOM_DEFAULT_MS = 6 * 3600 * 1000;
const ROOM_MAX_MS = 3 * 24 * 3600 * 1000;
const HW_MIN_LEAD_MS = 10 * 60 * 1000;
const HW_MAX_LEAD_MS = 14 * 24 * 3600 * 1000;
const toLocalInput = time => {
  const date = new Date(time - new Date(time).getTimezoneOffset() * 60000);
  return date.toISOString().slice(0, 16);
};

function refreshRoomExpiry() {
  const input = $('#roomExpires');
  if (!input) return;
  const now = Date.now();
  input.min = toLocalInput(now + ROOM_MIN_MS);
  input.max = toLocalInput(now + ROOM_MAX_MS);
  if (!input.value) input.value = toLocalInput(now + ROOM_DEFAULT_MS);
}

function refreshHomeworkDue() {
  const input = $('#hwDue');
  if (!input) return;
  const now = Date.now();
  input.min = toLocalInput(now + HW_MIN_LEAD_MS);
  input.max = toLocalInput(now + HW_MAX_LEAD_MS);
  if (!input.value) input.value = toLocalInput(now + 2 * 24 * 3600 * 1000);
}

// Fills "Who does it" in the homework settings with the teacher's classes (08b-homework.js keeps them in localStorage).
function refreshHomeworkClasses() {
  const select = $('#hwClass');
  if (!select) return;
  const keep = select.value;
  let classes = [];
  try {
    classes = JSON.parse(localStorage.getItem('skimquiz-classes') || '[]');
  } catch {
    classes = [];
  }
  select.length = 1;
  (Array.isArray(classes) ? classes : []).forEach(c => {
    if (c?.id && Array.isArray(c.students))
      select.add(new Option(`Class: ${c.name} (${c.students.length} students, sign in with their code)`, c.id));
  });
  select.value = [...select.options].some(o => o.value === keep) ? keep : '';
  refreshAntiCheatState();
  // The same classes for live rooms (Settings > Live room > Class list).
  const room = $('#roomClass');
  if (room) {
    const keepRoom = room.value;
    room.length = 1;
    (Array.isArray(classes) ? classes : []).forEach(c => {
      if (c?.id && Array.isArray(c.students)) room.add(new Option(`${c.name} (${c.students.length} students)`, c.id));
    });
    room.value = [...room.options].some(o => o.value === keepRoom) ? keepRoom : '';
  }
}

// The one-line summary on the closed "Anti-cheat (optional)" section, and "One phone per student" only when a class is chosen.
function refreshAntiCheatState() {
  const select = $('#hwClass');
  const lock = $('#hwLock');
  const graded = $('#hwGraded');
  const label = $('#hwAntiCheatState');
  if (!select || !lock || !graded || !label) return;
  lock.disabled = !select.value;
  if (!select.value) lock.checked = false;
  const on = [
    select.value
      ? `class ${select.options[select.selectedIndex].text.replace(/^Class: /, '').replace(/ \(.*$/, '')}`
      : '',
    lock.checked ? 'one phone each' : '',
    graded.checked ? 'answers checked on the server' : '',
  ].filter(Boolean);
  label.textContent = on.length ? `on: ${on.join(' · ')}` : 'off: students type any name';
  // "Also give it to": the other classes, each getting its own copy of the homework.
  const more = $('#hwMoreClasses');
  if (more) {
    let classes = [];
    try {
      classes = JSON.parse(localStorage.getItem('skimquiz-classes') || '[]');
    } catch {
      classes = [];
    }
    const others = (Array.isArray(classes) ? classes : []).filter(
      c => c?.id && Array.isArray(c.students) && c.id !== select.value
    );
    const ticked = new Set($$('input:checked', more).map(box => box.value));
    more.hidden = !select.value || !others.length;
    more.innerHTML = more.hidden
      ? ''
      : `<span class="field">Also give it to</span>${others.map(c => `<label class="check-row"><input type="checkbox" value="${escapeHTML(c.id)}"${ticked.has(c.id) ? ' checked' : ''}><span translate="no">${escapeHTML(c.name)}</span> <span class="muted small">(${c.students.length})</span></label>`).join('')}<span class="muted small">Each class gets its own link, codes and results.</span>`;
  }
}
document.addEventListener('change', event => {
  if (event.target.closest?.('#hwAntiCheat')) refreshAntiCheatState();
});

function ordinal(n) {
  const tail = n % 100;
  if (tail >= 11 && tail <= 13) return `${n}th`;
  return `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'}`;
}

function boardTextHTML(scores, myId, limit) {
  const rows = [];
  scores.forEach((entry, index) =>
    rows.push({ ...entry, place: index && entry.score === scores[index - 1].score ? rows[index - 1].place : index + 1 })
  );
  const shown = rows.slice(0, limit);
  const mine = rows.find(row => myId && row.id === myId);
  const line = row =>
    `<div class="board-line${row.id === myId ? ' board-me' : ''}"><span class="board-rank">${ordinal(row.place)}</span><span class="board-name">${escapeHTML(row.name)}</span><span class="board-pts">${row.score.toLocaleString()}</span></div>`;
  let html = shown.map(line).join('');
  if (mine && !shown.includes(mine)) html += `<div class="board-gap">…</div>${line(mine)}`;
  else if (rows.length > shown.length) html += `<div class="board-gap">+${rows.length - shown.length} more</div>`;
  return html;
}

const passageParagraphs = paragraphs => paragraphs.map(text => `<p>${escapeHTML(text)}</p>`).join('');

// Boundary-aligned 1 Hz second ticker: wakes the CPU once per second instead of 5-10x/s polling, keeping holder[key] cancelable.
function tickSeconds(holder, key, endAt, onSecond) {
  window.clearTimeout(holder[key]);
  let last = -1;
  const step = () => {
    const ms = endAt - Date.now();
    const sec = Math.max(0, Math.ceil(ms / 1000));
    if (sec !== last) {
      last = sec;
      if (onSecond(sec) === false) {
        holder[key] = null;
        return;
      }
    }
    if (ms <= 0) {
      holder[key] = null;
      return;
    }
    holder[key] = window.setTimeout(step, ms % 1000 || 1000);
  };
  step();
}

// Big 3-2-1 screen drawn into `stage` before a question; wakes once per second on exact boundaries.
function runCountdown(stage, ms, label, done) {
  const box = $(stage);
  if (!box) return;
  const endAt = Date.now() + ms;
  let number = null;
  let timer = 0;
  const step = () => {
    const rem = endAt - Date.now();
    const left = Math.max(0, Math.ceil(rem / 1000));
    if (left <= 0) {
      done();
      return;
    }
    if (!number) {
      box.innerHTML = `<div class="play-card result-hero"><p class="countdown-label">${escapeHTML(label)}</p><div class="countdown-num" id="countdownNum"></div><p>Get ready…</p></div>`;
      number = $('#countdownNum', box);
    }
    if (!number || !number.isConnected) return;
    number.textContent = String(left);
    sqSound('tick');
    if (document.getElementById('pack-motion') || document.getElementById('pack-quiz-motion')) {
      number.classList.remove('tick');
      void number.offsetWidth;
      number.classList.add('tick');
    }
    timer = window.setTimeout(step, rem % 1000 || 1000);
    if (stage === '#playStage') state.localTimer = timer;
    else if (stage === '#livePlayerStage') state.playerTimer = timer;
  };
  step();
}

/* ---------- On-demand script loader (keeps initial boot small while preserving offline APP_SHELL) ---------- */
const loadedScripts = new Map();
function loadOneScript(src) {
  src = src.replace(/^\/js\//, window.SKIMQUIZ_JS || '/js/'); // old browsers get the converted copy (js/00-loader.js)
  if (!loadedScripts.has(src)) {
    loadedScripts.set(
      src,
      new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = src;
        script.onload = () => resolve();
        script.onerror = () => {
          loadedScripts.delete(src);
          reject(new Error(`Could not load ${src}`));
        };
        document.head.append(script);
      })
    );
  }
  return loadedScripts.get(src);
}
async function loadScripts(files) {
  for (const file of files) await loadOneScript(file);
}

const ensureMedia = () => loadScripts(['/js/01b-media.js']);
const ensureParse = () =>
  loadScripts([
    '/js/01b-media.js',
    '/js/02-parser.js',
    '/js/02d-kinds.js',
    '/js/02b-formats.js',
    '/js/02c-game.js',
    '/js/04-plaintext.js',
  ]);
const ensureEditor = async () => {
  await ensureParse();
  await loadScripts(['/js/03-editor-library.js', '/js/05-builder.js']);
  if (typeof bindEditorEvents === 'function') bindEditorEvents();
};
const ensurePlay = async () => {
  await ensureParse();
  await loadScripts([
    '/js/06-local-play.js',
    '/js/06b-formats-play.js',
    '/js/06c-study.js',
    '/js/06d-exam.js',
    '/js/06e-mistakes.js',
  ]);
};
const ensurePlayer = () => {
  loadIceServers();
  return loadScripts([
    '/js/01b-media.js',
    '/js/02c-game.js',
    '/js/02d-kinds.js',
    '/js/07b-lesson-live.js',
    '/js/07c-modes.js',
    '/js/08-live-player.js',
    '/js/06e-mistakes.js',
  ]);
};
const ensureHost = async () => {
  loadIceServers();
  await ensureEditor();
  await ensurePlay();
  await loadScripts(['/js/07-live-host.js', '/js/07b-lesson-live.js', '/js/07c-modes.js']);
};
const ensureHomework = async () => {
  await ensurePlay();
  await loadScripts(['/js/08b-homework.js']);
  await ensureShare();
};
const ensureShare = async () => {
  await ensureParse();
  await loadScripts(['/js/12-share.js']);
};
const ensureRemote = () => loadScripts(['/js/17-remote.js']);
const ensureImport = () => loadScripts(['/js/16-import.js']);
const ensurePictures = () => loadScripts(['/js/15-pictures.js']);
const ensureBackup = () => loadScripts(['/js/01b-media.js', '/js/11-backup.js']); // the media checks are shared
const ensureSheets = () => loadScripts(['/js/13-sheets.js']);
const ensurePrint = async () => {
  await ensureParse();
  await loadScripts(['/js/14-print.js']);
};
// Homework hand-ins waiting for a connection (js/08b-homework.js hwFlushOutbox): tried when the page opens, when the browser is back
// online and every 30 seconds while something waits. The homework script is only loaded when there is something to send.
function hwOutboxWaiting() {
  try {
    return (JSON.parse(localStorage.getItem('skimquiz-hw-outbox') || '[]') || []).length > 0;
  } catch {
    return false;
  }
}
function flushHomeworkOutbox() {
  if (!hwOutboxWaiting() || navigator.onLine === false) return;
  ensureHomework()
    .then(() => (typeof hwFlushOutbox === 'function' ? hwFlushOutbox() : null))
    .catch(() => {});
}
window.addEventListener('online', flushHomeworkOutbox);
window.setInterval(flushHomeworkOutbox, 30000);
window.setTimeout(flushHomeworkOutbox, 3000);

/* ---------- Optional sound effects (Off by default; js/10c-sound.js is fetched only when turned on) ---------- */
const SOUND_KEY = 'skimquiz-sound';
const SOUND_VOL_KEY = 'skimquiz-sound-vol';
const soundProfile = () => {
  try {
    const v = localStorage.getItem(SOUND_KEY);
    if (v === 'on') return 'minimal';
    return ['minimal', 'chiptune', 'lofi'].includes(v) ? v : 'off';
  } catch {
    return 'off';
  }
};
const soundOn = () => soundProfile() !== 'off';
const soundVolume = () => {
  try {
    const n = Number(localStorage.getItem(SOUND_VOL_KEY));
    return Number.isFinite(n) && n >= 10 && n <= 100 ? n / 100 : 0.7;
  } catch {
    return 0.7;
  }
};
const ensureSound = () => loadScripts(['/js/10c-sound.js']);
function sqSound(kind) {
  const profile = soundProfile();
  if (profile === 'off') return;
  if (typeof playSound === 'function') {
    try {
      playSound(kind, profile, soundVolume());
    } catch {
      /* audio is optional */
    }
  } else ensureSound().catch(() => {});
}

const sqResultSound = (ok, streak = 0) => sqSound(ok ? (streak >= 3 ? 'streak' : 'ok') : 'bad');

// Typed answers: compare ignoring case, extra spaces and end punctuation.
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
const choiceList = choice => (Array.isArray(choice) ? choice : Number.isInteger(choice) ? [choice] : []);

function toast(message, kind = '') {
  const region = $('#toastRegion');
  const item = document.createElement('div');
  item.className = `toast ${kind}`;
  item.textContent = message;
  region.append(item);
  window.setTimeout(() => item.remove(), 3200);
}

function setMessage(target, message, kind = '') {
  const node = typeof target === 'string' ? $(target) : target;
  if (!node) return;
  node.textContent = message;
  node.className = node.className.replace(/\b(error|success)\b/g, '').trim();
  if (kind) node.classList.add(kind);
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('This browser does not support IndexedDB.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(MEDIA_STORE)) db.createObjectStore(MEDIA_STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error || new Error('Could not open local storage.'));
  });
}

function dbTransaction(mode, operation) {
  return new Promise((resolve, reject) => {
    if (!state.db) return reject(new Error('Local database is not ready.'));
    const transaction = state.db.transaction(STORE_NAME, mode);
    const store = transaction.objectStore(STORE_NAME);
    let request;
    try {
      request = operation(store);
    } catch (error) {
      reject(error);
      return;
    }
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onerror = () => reject(transaction.error || new Error('Local storage operation failed.'));
    transaction.onabort = () => reject(transaction.error || new Error('Local storage operation was cancelled.'));
  });
}

const getQuizRecord = id => dbTransaction('readonly', store => store.get(id));

/* ---------- Library card metadata & views (kept in boot shell so Dashboard & Library open without loading editor/play JS) ---------- */
const CONTENT_TYPES = {
  quiz: { label: 'Quiz', unit: 'question' },
  lesson: { label: 'Lesson', unit: 'slide' },
  passage: { label: 'Passage', unit: 'question' },
  flashcards: { label: 'Flashcards', unit: 'card' },
  tickets: { label: 'Exam tickets', unit: 'ticket' },
};
const recordType = record => (CONTENT_TYPES[record?.type] ? record.type : 'quiz');
const recordUnit = record =>
  `${record.questionCount} ${CONTENT_TYPES[recordType(record)].unit}${record.questionCount === 1 ? '' : 's'}`;
const PLAY_LABEL = { quiz: 'Play', lesson: 'Present', passage: 'Read', flashcards: 'Study', tickets: 'Memorize' };
const QUIZ_ICONS = ['brain', 'rocket', 'globe', 'bolt', 'target', 'flask'];
const TYPE_ICONS = { lesson: 'pad', passage: 'books', flashcards: 'brain', tickets: 'target' };

// Fast, allocation-light peek at .md frontmatter + question kinds so cards show real quiz type/format without pinning full .raw text in RAM.
const TF_WORDS = new Set([
  'true',
  'false',
  'yes',
  'no',
  'верно',
  'неверно',
  'правда',
  'ложь',
  'да',
  'нет',
  'vrai',
  'faux',
  'verdadero',
  'falso',
  'wahr',
  'falsch',
  'doğru',
  'yanlış',
  '对',
  '错',
  '正确',
  '错误',
  'صحيح',
  'خطأ',
]);

function detectQuestionStyle(body) {
  let hasChoice = false;
  let hasMulti = false;
  let hasTyped = false;
  let allTF = true;
  let qOpts = 0;
  let qCorrect = 0;
  let qAllTF = true;
  let inQ = false;
  const finishQ = () => {
    if (!inQ || !qOpts) return;
    hasChoice = true;
    if (qCorrect > 1) hasMulti = true;
    if (qOpts !== 2 || !qAllTF) allTF = false;
  };
  const slice = body.length > 524288 ? body.slice(0, 524288) : body;
  for (const rawLine of slice.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('## ')) {
      finishQ();
      inQ = true;
      qOpts = 0;
      qCorrect = 0;
      qAllTF = true;
      continue;
    }
    if (!inQ) continue;
    if (line.startsWith('= ')) {
      hasTyped = true;
    } else if (/^[-*]\s+\[[xX ]\]\s+/.test(line)) {
      qOpts += 1;
      if (/^[-*]\s+\[[xX]\]/.test(line)) qCorrect += 1;
      const text = line
        .replace(/^[-*]\s+\[[xX ]\]\s+/, '')
        .trim()
        .toLowerCase();
      if (!TF_WORDS.has(text)) qAllTF = false;
    }
  }
  finishQ();
  if (hasTyped && hasChoice) return 'Mixed';
  if (hasTyped) return 'Typed';
  if (!hasChoice) return '';
  if (allTF) return 'True / False';
  if (hasMulti) return 'Multi-answer';
  return 'Multiple choice';
}

function peekCardMeta(raw) {
  const meta = {
    rawType: '',
    rawSeconds: -1,
    masteryMode: false,
    examMinutes: 0,
    pickQuestions: 0,
    studyMode: '',
    scheduler: '',
    questionStyle: '',
  };
  if (typeof raw !== 'string') return meta;
  let body = raw;
  if (raw.startsWith('---')) {
    const end = raw.indexOf('\n---', 3);
    if (end >= 0) {
      const head = raw.slice(3, Math.min(end, 1600));
      body = raw.slice(end + 4);
      for (const line of head.split(/\r?\n/)) {
        const colon = line.indexOf(':');
        if (colon < 1) continue;
        const key = line.slice(0, colon).trim().toLowerCase();
        const val = line
          .slice(colon + 1)
          .trim()
          .replace(/^['"]|['"]$/g, '');
        if (!val) continue;
        if (key === 'type') {
          const t = val.toLowerCase();
          if (CONTENT_TYPES[t]) meta.rawType = t;
        } else if (key === 'seconds_per_question' || key === 'seconds') {
          const s = parseInt(val, 10);
          if (Number.isFinite(s) && s >= 0) meta.rawSeconds = s;
        } else if (key === 'mastery_mode' || key === 'adhd_mode') {
          meta.masteryMode = /^(true|yes|on|1)$/i.test(val);
        } else if (key === 'exam_minutes') {
          const m = parseInt(val, 10);
          if (Number.isFinite(m) && m > 0) meta.examMinutes = m;
        } else if (key === 'pick_questions') {
          const p = parseInt(val, 10);
          if (Number.isFinite(p) && p > 0) meta.pickQuestions = p;
        } else if (key === 'study_mode') {
          const sm = val.toLowerCase();
          if (sm === 'write' || sm === 'cloze') meta.studyMode = sm;
        } else if (key === 'scheduler') {
          if (val.toLowerCase() === 'fsrs') meta.scheduler = 'fsrs';
        }
      }
    }
  }
  const t = meta.rawType || 'quiz';
  if (t === 'quiz' || t === 'passage') meta.questionStyle = detectQuestionStyle(body);
  return meta;
}

function cardKindInfo(record, tone) {
  const type = recordType(record);
  if (type === 'tickets' && record.studyMode === 'write')
    return { label: 'Exam Ticket Practice', icon: 'shield-check', tag: 'tickets exam write practice defense' };
  if (type === 'tickets') return { label: CONTENT_TYPES.tickets.label, icon: TYPE_ICONS.tickets, tag: 'tickets' };
  if (type === 'flashcards')
    return { label: CONTENT_TYPES.flashcards.label, icon: TYPE_ICONS.flashcards, tag: 'flashcards cards' };
  if (type === 'lesson') return { label: CONTENT_TYPES.lesson.label, icon: TYPE_ICONS.lesson, tag: 'lesson slides' };
  if (type === 'passage')
    return { label: CONTENT_TYPES.passage.label, icon: TYPE_ICONS.passage, tag: 'passage reading' };
  if (record.masteryMode) return { label: 'Mastery Quiz', icon: 'bolt', tag: 'quiz mastery practise' };
  if (record.questionStyle === 'True / False')
    return { label: 'True / False', icon: 'scale', tag: 'quiz true false tf' };
  if (record.questionStyle === 'Multi-answer')
    return { label: 'Multi-answer', icon: 'check', tag: 'quiz multi answer multiple' };
  if (record.questionStyle === 'Typed') return { label: 'Typed quiz', icon: 'pencil', tag: 'quiz typed written text' };
  if (record.questionStyle === 'Mixed') return { label: 'Mixed quiz', icon: 'puzzle', tag: 'quiz mixed typed choice' };
  if (record.questionStyle === 'Multiple choice')
    return { label: 'Multiple choice', icon: QUIZ_ICONS[tone], tag: 'quiz multiple choice mc' };
  return { label: CONTENT_TYPES.quiz.label, icon: QUIZ_ICONS[tone], tag: 'quiz' };
}

function cardDetailChips(record) {
  const type = recordType(record);
  const chips = [];
  if (type === 'quiz') {
    if (record.masteryMode && record.questionStyle) chips.push(record.questionStyle);
    if (record.examMinutes > 0) chips.push(`${record.examMinutes} min`);
    else if (record.secondsPerQuestion > 0) chips.push(`${record.secondsPerQuestion}s`);
    else if (!record.draft) chips.push('No timer');
  } else if (type === 'tickets') {
    if (record.studyMode === 'write') chips.push('Write & Check');
    else if (record.studyMode === 'cloze') chips.push('Cloze');
    if (record.scheduler === 'fsrs') chips.push('FSRS');
  } else if (type === 'passage') {
    if (record.questionStyle) chips.push(record.questionStyle);
    if (record.pickQuestions > 0) chips.push(`${record.pickQuestions} picked`);
  }
  return chips;
}

function cardAutoSummary(record, kind, chips) {
  const parts = [record.draft ? `Draft · ${kind.label}` : kind.label, recordUnit(record)];
  if (chips.length) parts.push(...chips);
  return parts.join(' · ');
}

function renderQuizCard(record) {
  const updated = record.updatedAt ? new Date(record.updatedAt) : null;
  const dateLabel = updated ? DATE_TIME_FMT.format(updated) : '';
  const tone = [...String(record.id)].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) >>> 0, 7) % QUIZ_ICONS.length;
  const id = escapeHTML(record.id);
  const kind = cardKindInfo(record, tone);
  const chips = cardDetailChips(record);
  const summary = record.description || cardAutoSummary(record, kind, chips);
  const chipHtml = chips.map(c => `<span class="quiz-chip">${escapeHTML(c)}</span>`).join('');
  return `<article class="quiz-card tone-${tone}${record.draft ? ' is-draft' : ''}" data-quiz-id="${id}">
    <div class="quiz-cover"><span class="quiz-kind">${escapeHTML(kind.label)}</span>${record.draft ? '<span class="draft-flag">Draft</span>' : ''}<span class="quiz-tools"><button class="quiz-menu" data-action="duplicate" data-id="${id}" title="Make a copy" aria-label="Make a copy of ${escapeHTML(record.title)}"><svg class="ico ico-s" aria-hidden="true"><use href="#i-copy"/></svg></button><button class="quiz-menu" data-action="folder" data-id="${id}" title="Folder" aria-label="Put ${escapeHTML(record.title)} in a folder"><svg class="ico ico-s" aria-hidden="true"><use href="#i-folder"/></svg></button><button class="quiz-menu" data-action="delete" data-id="${id}" title="Delete quiz" aria-label="Delete quiz: ${escapeHTML(record.title)}"><svg class="ico ico-s" aria-hidden="true"><use href="#i-trash"/></svg></button></span></div>
    <div class="quiz-body">
      <h3 title="${escapeHTML(record.title)}">${escapeHTML(record.title)}</h3>
      <p${record.description ? '' : ' class="is-auto"'} title="${escapeHTML(summary)}">${escapeHTML(summary)}</p>
      <div class="quiz-meta">${record.folder ? `<span class="quiz-chip quiz-folder" translate="no"><svg class="ico ico-s" aria-hidden="true"><use href="#i-folder"/></svg>${escapeHTML(record.folder)}</span>` : ''}<span>${recordUnit(record)}</span>${chipHtml}<span class="quiz-date">${escapeHTML(dateLabel)}</span></div>
      <div class="quiz-actions">${record.draft ? '' : `<button class="qa-primary" data-action="play" data-id="${id}"><svg class="ico ico-s" aria-hidden="true"><use href="#i-play"/></svg> ${PLAY_LABEL[recordType(record)]}</button>`}<button${record.draft ? ' class="qa-primary"' : ''} data-action="edit" data-id="${id}">${record.draft ? 'Finish draft' : 'Edit'}</button>${record.draft ? '' : `<button data-action="settings" data-id="${id}" title="Assign homework, host &amp; settings" aria-label="Settings for ${escapeHTML(record.title)}"><svg class="ico ico-s" aria-hidden="true"><use href="#i-gear"/></svg></button>`}<button data-action="download" data-id="${id}" aria-label="Download ${escapeHTML(record.title)}">↓</button>${record.draft ? '' : `<button data-action="share" data-id="${id}" title="Share a secret link or publish to the gallery" aria-label="Share ${escapeHTML(record.title)}"><svg class="ico ico-s" aria-hidden="true"><use href="#i-globe"/></svg></button>`}</div>
    </div>
  </article>`;
}

// Dashboard card for students: homework opened on this device that still needs doing (the list is kept by 08b-homework.js).
function syncHomeworkTodoCard() {
  const card = $('#hwTodoCard');
  if (!card) return;
  let list = [];
  try {
    list = JSON.parse(localStorage.getItem('skimquiz-hw-mine') || '[]') || [];
  } catch {
    list = [];
  }
  const now = Date.now();
  const todo = (Array.isArray(list) ? list : []).filter(
    item =>
      item &&
      item.d > now &&
      !(item.o && now < item.o) &&
      !localStorage.getItem(`skimquiz-hw-done-${item.id}`) &&
      !(item.p && localStorage.getItem(`skimquiz-hw-runs-${item.id}`))
  );
  card.hidden = !todo.length;
  if (!todo.length) return;
  const soonest = todo.reduce((a, b) => (a.d < b.d ? a : b));
  card.innerHTML = `<div><strong>Homework to do: ${todo.length}</strong><p>Next due ${escapeHTML(DATE_TIME_FMT.format(new Date(soonest.d)))}: <span translate="no">${escapeHTML(soonest.t)}</span></p></div><button class="button button-primary" type="button" id="hwTodoOpen">My homework</button>`;
  $('#hwTodoOpen')?.addEventListener('click', () => {
    state.hwOpen = null;
    state.hw = null;
    setView('homework');
  });
}

// Dashboard card for "My mistakes" (js/06e-mistakes.js); read straight from storage so the dashboard needs no extra script.
function syncMistakesCard() {
  const card = $('#mistakesCard');
  if (!card) return;
  let count = 0;
  try {
    count = (JSON.parse(localStorage.getItem('skimquiz-mistakes') || '[]') || []).length;
  } catch {
    /* none */
  }
  card.hidden = !count;
  if (count)
    card.innerHTML = `<div><strong>My mistakes</strong><p>${count} question${count === 1 ? '' : 's'} you got wrong, saved on this device to practise again.</p></div><button class="button button-primary" type="button" id="mistakesOpen">Practise</button>`;
  $('#mistakesOpen')?.addEventListener('click', () => setView('mistakes'));
}

function renderDashboard() {
  $('#libraryCount').textContent = String(state.quizzes.length);
  syncHomeworkTodoCard();
  const latest = state.quizzes.slice(0, 3);
  $('#recentQuizzes').innerHTML = latest.map(renderQuizCard).join('');
  $('#dashboardEmpty').hidden = latest.length > 0;
  renderRecentBoards();
}

function renderLibrary() {
  $('#libraryCount').textContent = String(state.quizzes.length);
  if (state.view !== 'library') return;
  const query = ($('#librarySearch')?.value || '').trim().toLowerCase();
  renderFolderChips();
  const folder = state.libraryFolder ?? '';
  const records = state.quizzes.filter(record => {
    if (folder === '\u0000none' ? record.folder : folder && record.folder !== folder) return false;
    if (!query) return true;
    const kind = cardKindInfo(record, 0);
    const dateStr = record.updatedAt ? DATE_TIME_FMT.format(new Date(record.updatedAt)) : '';
    const hay =
      `${record.title} ${record.description} ${record.folder || ''} ${kind.label} ${kind.tag} ${record.questionStyle || ''} ${record.masteryMode ? 'mastery' : ''} ${record.draft ? 'draft' : ''} ${record.scheduler || ''} ${dateStr}`.toLowerCase();
    return hay.includes(query);
  });
  $('#libraryQuizzes').innerHTML = records.map(renderQuizCard).join('');
  $('#libraryEmpty').hidden = records.length > 0;
  const drafts = records.filter(record => record.draft).length;
  $('#libraryTotal').textContent =
    `${records.length} ${records.length === 1 ? 'quiz' : 'quizzes'}${drafts ? ` · ${drafts} ${drafts === 1 ? 'draft' : 'drafts'}` : ''}`;
  if (query && !records.length) $('#libraryEmpty').querySelector('strong').textContent = 'No matching quizzes';
  else $('#libraryEmpty').querySelector('strong').textContent = 'No quizzes saved yet';
}

// Folder chips above the library: All, each folder, and "No folder". Shown once there is at least one folder.
function renderFolderChips() {
  const box = $('#libraryFolders');
  if (!box) return;
  const names = [...new Set(state.quizzes.map(record => record.folder).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b)
  );
  if (state.libraryFolder && state.libraryFolder !== '\u0000none' && !names.includes(state.libraryFolder))
    state.libraryFolder = '';
  box.hidden = !names.length;
  if (!names.length) {
    box.innerHTML = '';
    return;
  }
  const chip = (value, label, count, raw = false) =>
    `<button type="button" class="folder-chip" data-folder="${escapeHTML(value)}" aria-pressed="${(state.libraryFolder || '') === value}"${raw ? ' translate="no"' : ''}>${raw ? escapeHTML(label) : label} <span class="muted">${count}</span></button>`;
  box.innerHTML =
    chip('', 'All', state.quizzes.length) +
    names.map(name => chip(name, name, state.quizzes.filter(r => r.folder === name).length, true)).join('') +
    chip('\u0000none', 'No folder', state.quizzes.filter(r => !r.folder).length);
}

// A copy of a quiz, next to it in the library, titled "… (copy)". Homework and shares of the original are not copied.
async function duplicateQuiz(id) {
  const record = await getQuizRecord(id);
  if (!record) return;
  const title = `${record.title} (copy)`.slice(0, 120);
  const raw = /^---[\s\S]*?\ntitle:.*$/m.test(record.raw)
    ? record.raw.replace(/^(---[\s\S]*?\n)title:.*$/m, `$1title: ${title}`)
    : record.raw;
  await saveQuizRecord({ ...record, id: makeId(), title, raw, updatedAt: Date.now() });
  toast(`Copied: ${title}`, 'success');
}

async function moveQuizToFolder(id) {
  const record = await getQuizRecord(id);
  if (!record) return;
  const names = [...new Set(state.quizzes.map(item => item.folder).filter(Boolean))].sort();
  $('#folderDialog')?.remove();
  const box = document.createElement('div');
  box.id = 'folderDialog';
  box.className = 'print-dialog';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', 'Folder');
  box.innerHTML = `<form class="panel print-dialog-card"><h2>Folder</h2><p class="muted" translate="no">${escapeHTML(record.title)}</p>
    <label class="field" for="folderName">Folder name</label><input id="folderName" list="folderNames" maxlength="40" value="${escapeHTML(record.folder || '')}" placeholder="e.g. Grade 7 · Physics" autocomplete="off"><datalist id="folderNames">${names.map(n => `<option value="${escapeHTML(n)}">`).join('')}</datalist>
    ${names.length ? `<div class="folder-picks">${names.map(n => `<button type="button" class="folder-chip" data-pick="${escapeHTML(n)}" translate="no">${escapeHTML(n)}</button>`).join('')}</div>` : ''}
    <p class="muted small">Leave it empty to take the quiz out of its folder.</p>
    <div class="actions"><button class="button" type="button" data-folder-cancel>Cancel</button><button class="button button-primary" type="submit">Save</button></div></form>`;
  document.body.append(box);
  const input = $('#folderName', box);
  input.focus();
  input.select();
  box.addEventListener('click', event => {
    if (event.target === box || event.target.closest('[data-folder-cancel]')) box.remove();
    const pick = event.target.closest('[data-pick]');
    if (pick) {
      input.value = pick.dataset.pick;
      input.focus();
    }
  });
  box.addEventListener('keydown', event => {
    if (event.key === 'Escape') box.remove();
  });
  $('form', box).addEventListener('submit', async event => {
    event.preventDefault();
    const folder = cleanFolder(input.value);
    box.remove();
    await saveQuizRecord({ ...record, folder });
    toast(folder ? `Moved to ${folder}.` : 'Taken out of its folder.', 'success');
  });
}

function updateStorageCount() {
  const count = state.quizzes.length;
  $('#storageCount').textContent = `${count} ${count === 1 ? 'quiz' : 'quizzes'} stored`;
  $('#storageNote').textContent =
    'Stored in this browser using IndexedDB. Clearing browser site data may remove local quizzes; keep exported .md backups.';
}

// Keep only card metadata in state.quizzes so large .md texts are not pinned in RAM; full .raw is fetched on demand via getQuizRecord.
const libraryMeta = v => ({
  id: v.id,
  title: v.title,
  description: v.description || '',
  type: v.type,
  questionCount: v.questionCount || 0,
  secondsPerQuestion: v.secondsPerQuestion ?? 0,
  updatedAt: v.updatedAt || 0,
  draft: Boolean(v.draft),
  folder: cleanFolder(v.folder),
  ...peekCardMeta(v.raw),
});
const cleanFolder = name =>
  String(name || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
async function refreshLibrary() {
  if (!state.db) return;
  const items = [];
  await dbTransaction('readonly', store => {
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      items.push(libraryMeta(cursor.value));
      cursor.continue();
    };
    return request;
  });
  items.sort((a, b) => b.updatedAt - a.updatedAt);
  state.quizzes = items;
  state.libraryReady = true;
  renderLibrary();
  renderDashboard();
  updateStorageCount();
}

// Saving one quiz updates its card in place instead of reading the whole library back (that grew slower with every quiz).
async function saveQuizRecord(record) {
  // Saving from the editor does not know the folder: a quiz keeps the folder it is in.
  if (!('folder' in record)) {
    const old = state.quizzes.find(item => item.id === record.id);
    if (old?.folder) record = { ...record, folder: old.folder };
  }
  await dbTransaction('readwrite', store => store.put(record));
  if (!state.libraryReady) await refreshLibrary();
  else {
    state.quizzes = [libraryMeta(record), ...state.quizzes.filter(item => item.id !== record.id)].sort(
      (a, b) => b.updatedAt - a.updatedAt
    );
    renderLibrary();
    renderDashboard();
    updateStorageCount();
  }
  scheduleAutoBackup();
}

/* ---------- Automatic backup ----------
   Quizzes live only in this browser, so two quiet safety nets run after every change:
   1. The browser is asked to keep this site's data when the disk fills up (navigator.storage.persist). Chrome, Edge and Safari
      decide this without asking; Firefox would show a question, so it is skipped there.
   2. If the person picked a backup folder (Chrome and Edge on computers, Settings > Storage), a backup file is written there a few
      seconds after each change, without asking. Nothing ever leaves the device.
   Where neither folder nor a recent backup exists, a small reminder appears on the dashboard every 2 weeks. */
const AUTO_BACKUP_EVERY_MS = 8000;
const BACKUP_REMIND_MS = 14 * 86400e3;
const autoBackupSupported = () => typeof window.showDirectoryPicker === 'function';

function autoBackupStore(mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('skimquiz-autobackup', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('h');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('h', mode);
      const req = run(tx.objectStore('h'));
      tx.oncomplete = () => {
        db.close();
        resolve(req?.result);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}
const autoBackupFolder = () =>
  autoBackupSupported()
    ? autoBackupStore('readonly', store => store.get('folder')).catch(() => null)
    : Promise.resolve(null);

async function keepStorage() {
  try {
    if (!navigator.storage?.persist || /Firefox\//.test(navigator.userAgent)) return;
    if (!(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    /* not supported */
  }
}

let autoBackupTimer = 0;
function scheduleAutoBackup() {
  keepStorage();
  try {
    localStorage.setItem('skimquiz-changed-at', String(Date.now()));
  } catch {
    /* private mode */
  }
  window.clearTimeout(autoBackupTimer);
  autoBackupTimer = window.setTimeout(() => runAutoBackup(false), AUTO_BACKUP_EVERY_MS);
}

// Writes a backup into the chosen folder. With `ask` (a click), the browser may show its permission question again.
async function runAutoBackup(ask) {
  const folder = await autoBackupFolder();
  if (!folder) {
    syncBackupBanner();
    return false;
  }
  try {
    let allowed = await folder.queryPermission({ mode: 'readwrite' });
    if (allowed !== 'granted' && ask) allowed = await folder.requestPermission({ mode: 'readwrite' });
    if (allowed !== 'granted') {
      syncBackupBanner(true);
      return false;
    }
    await ensureBackup();
    await writeFolderBackup(folder);
    syncBackupBanner();
    if (typeof renderAutoBackupRow === 'function') renderAutoBackupRow();
    return true;
  } catch (error) {
    syncBackupBanner(true);
    if (ask) toast(`Automatic backup failed: ${error.message}`, 'error');
    return false;
  }
}

// A one-time thank-you card for teachers. Hosting a live game or assigning homework adds 1 to a counter kept only in this browser;
// after 3 the dashboard asks once for a sign of support (nothing is sent anywhere, and "No thanks" hides it for good).
const SUPPORT_AFTER = 3;
function countTeacherUse() {
  try {
    localStorage.setItem('skimquiz-uses', String((Number(localStorage.getItem('skimquiz-uses')) || 0) + 1));
  } catch {
    /* private mode */
  }
}
function syncSupportBanner() {
  const box = $('#supportBanner');
  if (!box) return;
  let show = false;
  try {
    show =
      (Number(localStorage.getItem('skimquiz-uses')) || 0) >= SUPPORT_AFTER &&
      !localStorage.getItem('skimquiz-support-seen');
  } catch {
    show = false;
  }
  box.hidden = !show;
  if (!show) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = `<span><strong>Is SkimQuiz useful for your class?</strong> <span>It's free and has no ads. A quick "we use it" on GitHub, or a short signed letter of support, shows it works in real schools.</span></span><span class="actions"><a class="button button-primary" href="https://github.com/svttx" target="_blank" rel="noopener" data-support="yes">Show support</a><button type="button" class="link-button" data-support="no">No thanks</button></span>`;
  box.onclick = event => {
    if (!event.target.closest('[data-support]')) return;
    try {
      localStorage.setItem('skimquiz-support-seen', '1');
    } catch {
      /* private mode */
    }
    window.setTimeout(syncSupportBanner, 0);
  };
}

// A live game this browser was hosting when the tab closed: offered on the dashboard until the room ends.
function syncHostResumeBanner() {
  const box = $('#hostResumeBanner');
  if (!box) return;
  let rec = null;
  try {
    rec = JSON.parse(localStorage.getItem('skimquiz-host-resume') || 'null');
  } catch {
    rec = null;
  }
  const live = rec && rec.expiresAt > Date.now() && !state.host;
  box.hidden = !live;
  if (!live) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = `<span><strong>Your live game is still open.</strong>${rec.title ? ` <strong translate="no">${escapeHTML(rec.title)}</strong>.` : ''} <span>Players who stayed connected are waiting.</span> <span translate="no">${escapeHTML(rec.code)}</span></span><span class="actions"><button type="button" class="button button-primary" data-host-resume="go">Continue hosting</button><button type="button" class="link-button" data-host-resume="drop">Forget it</button></span>`;
  box.onclick = async event => {
    const action = event.target.closest('[data-host-resume]')?.dataset.hostResume;
    if (action === 'drop') {
      try {
        localStorage.removeItem('skimquiz-host-resume');
      } catch {
        /* private mode */
      }
      syncHostResumeBanner();
      return;
    }
    if (action === 'go') {
      event.target.disabled = true;
      try {
        await ensureHost();
        await resumeHosting(rec);
      } catch (error) {
        toast(error.message, 'error');
        syncHostResumeBanner();
      }
    }
  };
}

// The dashboard reminder: shown when there are quizzes, no backup in 2 weeks and no folder, or when the folder needs a click again.
async function syncBackupBanner(paused = false) {
  const banner = $('#backupBanner');
  if (!banner) return;
  const read = key => Number(localStorage.getItem(key)) || 0;
  const count = state.library?.length || 0;
  const last = read('skimquiz-backup-at');
  const snoozed = read('skimquiz-backup-snooze') > Date.now();
  const folder = await autoBackupFolder();
  let html = '';
  if (folder && paused) {
    html = `<span><strong>Automatic backup is paused.</strong> The browser needs one click to keep writing to your backup folder.</span><button type="button" class="button button-primary" data-backup-banner="resume">Resume backup</button>`;
  } else if (
    !folder &&
    count &&
    !snoozed &&
    Date.now() - last > BACKUP_REMIND_MS &&
    read('skimquiz-changed-at') > last
  ) {
    html = `<span><strong>Your quizzes are saved only in this browser.</strong> <span>${last ? `Last backup: ${escapeHTML(SHORT_DATE_FMT.format(new Date(last)))}.` : 'You have no backup yet.'}</span> <span>If the browser's data is cleared, they are gone.</span></span><span class="actions"><button type="button" class="button button-primary" data-backup-banner="now">Back up now</button><button type="button" class="link-button" data-backup-banner="later">Later</button></span>`;
  }
  banner.innerHTML = html;
  banner.hidden = !html;
}

function bindBackupBanner() {
  $('#backupBanner')?.addEventListener('click', async event => {
    const action = event.target.closest('[data-backup-banner]')?.dataset.backupBanner;
    if (!action) return;
    if (action === 'resume') {
      if (await runAutoBackup(true)) toast('Automatic backup is on again.', 'success');
      return;
    }
    if (action === 'later') {
      try {
        localStorage.setItem('skimquiz-backup-snooze', String(Date.now() + 7 * 86400e3));
      } catch {
        /* private mode */
      }
      syncBackupBanner();
      return;
    }
    try {
      await ensureBackup();
      if (autoBackupSupported()) await chooseBackupFolder();
      else await exportLibraryBackup();
    } catch (error) {
      if (error?.name !== 'AbortError') toast(error.message, 'error');
    }
    syncBackupBanner();
  });
}

async function deleteQuiz(id) {
  await dbTransaction('readwrite', store => store.delete(id));
  await refreshLibrary();
  scheduleAutoBackup();
  await ensureMedia();
  await pruneMedia();
  toast('Quiz removed from this device.', 'success');
}

function goBack() {
  let previous = state.trail.pop();
  while (previous && ['play', 'host', 'livePlayer'].includes(previous)) previous = state.trail.pop();
  state.skipTrail = true;
  setView(previous || 'dashboard');
  state.skipTrail = false;
}

/* ---------- Play sessions: leave-confirmation + full screen ---------- */
const PLAY_VIEWS = ['play', 'host', 'livePlayer'];

// 'local' = an unfinished solo / homework run, 'live' = a player still in a live room, '' = nothing to protect.
function activeSession() {
  if (
    state.view === 'play' &&
    state.localRun &&
    !document.querySelector(
      '#playStage #finishLocalButton, #playStage #drillDone, #playStage #examDone, #playStage #hwBoard'
    )
  )
    return 'local';
  if (state.view === 'livePlayer' && state.player && !document.querySelector('#livePlayerStage #leaveLiveButton'))
    return 'live';
  return '';
}

// Asks before leaving; on yes tears the session down (homework: the points so far go to the leaderboard as "(left)"). Returns false when the player stays.
function quitSession(kind) {
  const run = state.localRun;
  if (kind === 'local') {
    const hw = run?.homework;
    const msg = hw?.practice
      ? 'Quit this practice run? It will be saved in your run history as "left early".'
      : hw
        ? `Quit this homework? Your ${Math.max(0, Math.round(run.score || 0)).toLocaleString()} points so far will go on the class leaderboard marked "(left)", and you cannot play it again.`
        : 'Quit this quiz? Your progress will be lost.';
    if (!window.confirm(i18nT(msg))) return false;
    if (typeof stopLocalTimer === 'function') stopLocalTimer();
    else {
      window.clearTimeout(state.localTimer);
      state.localTimer = null;
    }
    if (hw && typeof homeworkQuit === 'function') homeworkQuit(run);
    state.localRun = null;
    return true;
  }
  if (kind === 'live') {
    if (
      !window.confirm(i18nT('Leave this live game? You will stop playing; your points so far stay on the leaderboard.'))
    )
      return false;
    leaveLiveRoom();
    return true;
  }
  return true;
}

// Play views fill the page on their own (body.is-playing hides the top menu and footer and lets the quiz use the whole window).
// The browser's own full-screen mode (what F11 does) is never requested; if an older version left the browser in it, leave it.
function syncFullscreen(on) {
  document.body.classList.toggle('is-playing', on);
  if (on) return;
  try {
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      const p = exit && exit.call(document);
      if (p && p.catch) p.catch(() => {});
    }
  } catch {
    /* not supported */
  }
}

function setView(view) {
  if (view !== state.view) {
    const kind = activeSession();
    if (kind && !PLAY_VIEWS.includes(view) && !quitSession(kind)) return;
  }
  if (!state.skipTrail && view !== state.view) {
    state.trail.push(state.view);
    if (state.trail.length > 20) state.trail.shift();
  }
  if (view !== 'remote' && state.remote && typeof closeRemote === 'function') closeRemote();
  state.view = view;
  syncFullscreen(PLAY_VIEWS.includes(view));
  if (view !== 'play') delete document.documentElement.dataset.quizDesign;
  if (!['play', 'host', 'livePlayer'].includes(view)) {
    clearQuizAnimation();
  }
  syncPackGrids();
  // Release inactive stage DOM trees so detached cards, SVG QR codes and decoded <img> bitmaps do not stay pinned in RAM.
  if (view !== 'library') $('#libraryQuizzes')?.replaceChildren();
  if (view !== 'play' && !state.localRun) $('#playStage')?.replaceChildren();
  if (view !== 'host' && !state.host) $('#hostStage')?.replaceChildren();
  if (view !== 'livePlayer' && !state.player) $('#livePlayerStage')?.replaceChildren();
  if (view !== 'board') $('#boardStage')?.replaceChildren();
  if (view !== 'homework') $('#homeworkStage')?.replaceChildren();
  if (typeof releaseIdleMedia === 'function') releaseIdleMedia();
  $$('.view').forEach(panel => panel.classList.toggle('active', panel.dataset.viewPanel === view));
  $$('.nav-item[data-view]').forEach(button =>
    button.classList.toggle('active', button.dataset.view === (view === 'packs' ? 'settings' : view))
  );
  const titles = {
    mistakes: 'My mistakes',
    dashboard: 'Dashboard',
    make: 'Make a quiz',
    join: 'Join a quiz',
    library: 'My library',
    settings: 'Settings',
    packs: 'Themes and animations',
    play: 'Play quiz',
    host: 'Host live quiz',
    livePlayer: 'Live quiz',
    homework: 'Homework',
    board: 'Leaderboard',
    gallery: 'Gallery',
    shared: 'Shared quiz',
  };
  if (view === 'library') renderLibrary();
  if (view === 'make') {
    if (typeof showMake === 'function') showMake(false);
    else {
      $('#makeChooser').hidden = false;
      $('#makeEditor').hidden = true;
      $('#makeContinue').hidden = true;
    }
  }
  if (view === 'classes')
    ensureHomework()
      .then(() => {
        if (state.view === 'classes') renderClasses();
      })
      .catch(err => toast(err.message, 'error'));
  if (view === 'homework')
    ensureHomework()
      .then(() => {
        if (state.view === 'homework') renderHomework();
      })
      .catch(err => toast(err.message, 'error'));
  if (view === 'board') renderBoardView();
  if (view === 'mistakes')
    ensurePlay()
      .then(() => {
        if (state.view === 'mistakes') renderMistakes();
      })
      .catch(err => toast(err.message, 'error'));
  if (view === 'dashboard') renderRecentBoards();
  document.title = `${titles[view] || 'SkimQuiz'} · SkimQuiz`;
  window.scrollTo(0, 0);
  if (view === 'settings')
    ensureBackup()
      .then(() => {
        bindAutoBackupRow();
        renderAutoBackupRow();
      })
      .catch(() => {});
  if (view === 'dashboard') {
    syncHomeworkTodoCard();
    syncBackupBanner();
    syncHostResumeBanner();
    syncSupportBanner();
    syncMistakesCard();
  }
  if (view === 'gallery')
    ensureShare()
      .then(() => renderGallery())
      .catch(error => toast(error.message, 'error'));
}

function updateConnection() {
  document.body.classList.toggle('is-offline', !navigator.onLine);
}
