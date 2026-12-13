/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* Leaderboards kept on the server: a nickname and points (live rooms: 7 days; homework: until 7 days after the due date).

   Live rooms: the host's browser sends the plain list [{n, s}] to the hub (`hostSyncBoard`, 07-live-host.js); the room's Durable
   Object keeps it. Homework: each student's browser posts {k, n, s} to /api/hw/ID when they finish (`hwSubmit`, 08b-homework.js).
   Anyone with the room code or homework link can watch it live. Homework rows also carry per-question marks (1 right, 0 wrong,
   - not asked), which the server shows only to the teacher (header x-delete-token); the teacher's view adds a per-question
   summary and a CSV download. */

// Polling backs off while nothing changes (5 s, then up to 60 s) and starts fast again after a change. Every poll is a server
// request, and a class sitting on its result page for ten minutes used to cost about 4,000 of them.
const BOARD_POLL_MS = 5000;
const BOARD_POLL_MAX_MS = 60000;
const BOARD_KEEP_MS = 7 * 24 * 3600 * 1000;
const BOARDS_KEY = 'skimquiz-boards'; // host: [{code, title, at}] live rooms whose board is still kept (7 days from the first entry)

const boardLink = code => `${location.origin}/#board=${code}`;
const boardWhen = time => DATE_TIME_FMT.format(new Date(time));

function boardRecent() {
  const list = hwGet(BOARDS_KEY, []);
  return Array.isArray(list)
    ? list.filter(item => item && /^[A-Z0-9]{4,8}$/.test(item.code) && item.at > Date.now() - BOARD_KEEP_MS)
    : [];
}

// `at` is when the first entry was sent, so it is never moved forward by later updates.
function boardRemember(code, title) {
  const list = boardRecent();
  const old = list.find(item => item.code === code);
  hwSet(
    BOARDS_KEY,
    [
      { code, title: String(title || 'Live quiz').slice(0, 80), at: old ? old.at : Date.now() },
      ...list.filter(item => item.code !== code),
    ].slice(0, 10)
  );
}
function boardForget(code) {
  hwSet(
    BOARDS_KEY,
    boardRecent().filter(item => item.code !== code)
  );
}

// Per question: how many of the students who were asked it got it right. Only the teacher's view has the marks.
function boardQuestionStats(rows, prompts) {
  const marked = rows.filter(row => typeof row.r === 'string');
  if (!marked.length) return [];
  const total = Math.max(prompts.length, ...marked.map(row => row.r.length));
  return Array.from({ length: total }, (_, i) => {
    const asked = marked.filter(row => row.r[i] === '1' || row.r[i] === '0');
    const right = asked.filter(row => row.r[i] === '1').length;
    return {
      i,
      prompt: prompts[i] || '',
      asked: asked.length,
      right,
      pct: asked.length ? Math.round((100 * right) / asked.length) : null,
    };
  });
}

// Class-list homework: students on the list with no result yet.
const boardMissing = (data, teacher) =>
  teacher.roster ? teacher.roster.filter(s => !(data.rows || []).some(row => row.sid === s.i)) : [];

// Device lock: each student's random device tag, and flags for the teacher to look into (never acted on automatically).
function boardDevicesHTML(data, teacher) {
  if (!data.devices || !teacher.roster) return '';
  const name = id => escapeHTML(teacher.roster.find(s => s.i === id)?.n || 'A student');
  const when = time => escapeHTML(boardWhen(time));
  const flags = (data.flags || [])
    .map(flag => {
      const times = flag.n > 1 ? ` (${flag.n} times)` : '';
      if (flag.t === 'other')
        return `<li><strong>${name(flag.sid)}</strong>: this student’s code was used on a different phone or computer than the first time${times} (${when(flag.at)}). The work counted. Could be a new phone, could be someone else doing it. New phone? <button class="small-button" data-dev-reset="${escapeHTML(flag.sid)}">Reset phone</button></li>`;
      if (flag.t === 'shared')
        return `<li><strong>${flag.sids.map(name).join(' and ')}</strong> used the same phone or computer (${when(flag.at)}). Could be siblings sharing, could be one doing it for the other.</li>`;
      if (flag.t === 'guessing')
        return `<li><strong>${name(flag.sid)}</strong>: someone typed many wrong codes for this name (${when(flag.at)}). Maybe a typo, maybe guessing. We paused sign-in for this name for 15 minutes.</li>`;
      if (flag.t === 'unsigned')
        return `<li><strong>${name(flag.sid)}</strong>: an answer sheet arrived without the signature of the phone that started it${times} (${when(flag.at)}). It counted. This happens when a run takes longer than 8 hours, or when answers are sent some other way.</li>`;
      return '';
    })
    .join('');
  if (!data.lock)
    return flags
      ? `<details class="board-questions" open><summary><strong>Sign-in check</strong></summary><ul class="device-flags">${flags}</ul></details>`
      : '';
  const rows = teacher.roster
    .map(s => {
      const dev = data.devices[s.i];
      return `<div class="player-row"><span>${escapeHTML(s.n)}</span><span>${dev ? `<span class="muted small">phone</span> <code>${escapeHTML(dev.tag)}</code> <button class="small-button" data-dev-reset="${escapeHTML(s.i)}">Reset</button>` : '<span class="muted small">not started</span>'}</span></div>`;
    })
    .join('');
  return `<details class="board-questions"${flags ? ' open' : ''}><summary><strong>Phone check</strong> <span class="muted small">${flags ? `${(data.flags || []).length} thing${(data.flags || []).length === 1 ? '' : 's'} to look at` : 'all normal'}</span></summary>${flags ? `<ul class="device-flags">${flags}</ul>` : ''}<p class="muted small">Each student’s phone or computer gets a random label (it says nothing about the device). Anything odd shows above: treat it as a reason to ask the student, not as proof.</p><div class="player-list">${rows}</div></details>`;
}

// Open answers in graded homework wait for the teacher: one card per answer with right / wrong buttons.
// Answers that were marked stay listed (with the mark) so a slip can be changed.
function boardOpenHTML(data, teacher) {
  const rows = (data.rows || []).filter(row => row.o && typeof row.r === 'string');
  if (!rows.length || !teacher.markUrl) return '';
  const byQuestion = {};
  rows.forEach(row =>
    Object.entries(row.o).forEach(([i, text]) => (byQuestion[i] ||= []).push({ row, text, mark: row.r[i] }))
  );
  const waiting = Object.values(byQuestion)
    .flat()
    .filter(item => item.mark === '?').length;
  const blocks = Object.keys(byQuestion)
    .sort((a, b) => a - b)
    .map(
      i =>
        `<div class="open-mark-q"><p><strong>${Number(i) + 1}. ${richText(teacher.prompts?.[i] || '')}</strong></p>${byQuestion[i].map(({ row, text, mark }) => `<div class="open-mark${mark === '1' ? ' is-ok' : mark === '0' ? ' is-bad' : ''}"><div><span class="muted small">${escapeHTML(row.n)}</span><p translate="no">${escapeHTML(text)}</p></div><div class="open-mark-buttons"><button class="small-button" type="button" data-open-mark="${escapeHTML(row.k)}" data-i="${escapeHTML(i)}" data-ok="1" aria-pressed="${mark === '1'}" aria-label="Right">${ico('check', 'ico-s')}</button><button class="small-button" type="button" data-open-mark="${escapeHTML(row.k)}" data-i="${escapeHTML(i)}" data-ok="0" aria-pressed="${mark === '0'}" aria-label="Wrong">${ico('x', 'ico-s')}</button></div></div>`).join('')}</div>`
    )
    .join('');
  return `<details class="board-questions" open><summary><strong>Open answers to mark</strong> <span class="muted small">${waiting ? `${waiting} waiting` : 'all marked'}</span></summary>${blocks}</details>`;
}

function boardTeacherHTML(data, teacher) {
  const rows = data.rows || [];
  const missing = boardMissing(data, teacher);
  const missingHTML = teacher.roster
    ? `<details class="board-questions" open><summary><strong>Not handed in yet</strong> <span class="muted small">(${missing.length} of ${teacher.roster.length})</span></summary><p>${missing.length ? missing.map(s => escapeHTML(s.n)).join(', ') : 'Everyone has handed in.'}</p></details>`
    : '';
  if (!rows.length)
    return missingHTML
      ? `${missingHTML}${boardDevicesHTML(data, teacher)}<div class="actions" style="margin-top:12px"><button class="button" type="button" data-board-xlsx>Download results (Excel)</button><button class="button" type="button" data-board-csv>CSV</button></div>`
      : '';
  const stats = boardQuestionStats(rows, teacher.prompts || []);
  const table = stats.length
    ? `<details class="board-questions" open><summary><strong>Per question</strong> <span class="muted small">(hardest first)</span></summary><div class="player-list">${[
        ...stats,
      ]
        .filter(q => q.asked)
        .sort((a, b) => a.pct - b.pct)
        .map(
          q =>
            `<div class="player-row"><span>Q${q.i + 1}. ${escapeHTML(String(q.prompt).slice(0, 120))}</span><span><strong>${q.pct}%</strong> right <span class="muted small">(${q.right}/${q.asked})</span></span></div>`
        )
        .join('')}</div></details>`
    : '<p class="muted small">Per-question results appear for students who finish with this version of the app.</p>';
  return `${missingHTML}${boardDevicesHTML(data, teacher)}${boardOpenHTML(data, teacher)}${table}<div class="actions" style="margin-top:12px"><button class="button" type="button" data-board-xlsx>Download results (Excel)</button><button class="button" type="button" data-board-csv>CSV</button></div>`;
}

function boardCSV(data, teacher, format = 'csv') {
  const rows = [...(data.rows || [])].sort((a, b) => b.s - a.s);
  const stats = boardQuestionStats(rows, teacher.prompts || []);
  const n = stats.length;
  const head = [
    'Rank',
    'Nickname',
    'Points',
    'Submitted',
    ...(n ? ['Correct', 'Asked', ...stats.map(q => `Q${q.i + 1}`)] : []),
  ];
  const body = rows.map((row, index) => {
    const marks =
      typeof row.r === 'string'
        ? Array.from({ length: n }, (_, i) => (row.r[i] === '1' ? 1 : row.r[i] === '0' ? 0 : ''))
        : Array(n).fill('');
    return [
      index + 1,
      row.n,
      row.s,
      row.t ? new Date(row.t).toLocaleString() : '',
      ...(n ? [marks.filter(m => m === 1).length, marks.filter(m => m !== '').length, ...marks] : []),
    ];
  });
  // Everyone on the class list appears in the spreadsheet; students with no result get an empty row.
  boardMissing(data, teacher).forEach(student =>
    body.push(['', student.n, '', 'not handed in', ...(n ? ['', '', ...Array(n).fill('')] : [])])
  );
  const extra = n
    ? [
        [],
        ['% correct', '', '', '', '', '', ...stats.map(q => (q.pct == null ? '' : `${q.pct}%`))],
        ['Question', '', '', '', '', '', ...stats.map(q => String(q.prompt).slice(0, 200))],
      ]
    : [];
  downloadTable(
    `${String(teacher.title || 'homework')
      .replace(/[^0-9A-Za-z\u00C0-\uFFFF]+/g, '-')
      .slice(0, 60)}-results.csv`,
    [head, ...body, ...extra],
    format
  );
}

function boardHTML(data, myKey, opts = {}) {
  const rows = (data.rows || [])
    .map(row => ({ id: row.k, name: row.n, score: row.s }))
    .sort((a, b) => b.score - a.score);
  const head = `<div class="player-list-head"><span>LEADERBOARD</span><span>${rows.length} ${rows.length === 1 ? 'player' : 'players'}</span></div>`;
  const body = rows.length
    ? `<div class="board-text">${boardTextHTML(rows, myKey, 1000)}</div>`
    : '<div class="player-empty">No points yet. Nicknames and points appear here live.</div>';
  const keep = data.until
    ? `<p class="muted">Results are kept until ${escapeHTML(boardWhen(data.until))}, then deleted automatically.</p>`
    : '';
  return `<div class="player-list">${head}${body}</div>${keep}${opts.teacher ? boardTeacherHTML(data, opts.teacher) : ''}`;
}

// Draws the board into `el` and refreshes it every few seconds until `el` leaves the page or its view is hidden.
function boardWatch(el, path, myKey, emptyText, opts = {}) {
  if (!el) return;
  const token = (el.boardWatch = (el.boardWatch || 0) + 1);
  let latest = null;
  if (opts.teacher)
    el.onclick = async event => {
      if (event.target.closest('[data-board-csv]') && latest) boardCSV(latest, opts.teacher);
      if (event.target.closest('[data-board-xlsx]') && latest) boardCSV(latest, opts.teacher, 'xlsx');
      const mark = event.target.closest('[data-open-mark]');
      if (mark && opts.teacher.markUrl) {
        el.querySelectorAll('[data-open-mark]').forEach(button => {
          button.disabled = true;
        });
        const response = await fetch(new URL(opts.teacher.markUrl, getApiBase()), {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
          body: JSON.stringify({
            mark: { k: mark.dataset.openMark, i: Number(mark.dataset.i), ok: mark.dataset.ok === '1' },
          }),
        }).catch(() => null);
        if (!response?.ok) toast('Could not save the mark. Check your internet and try again.', 'error');
        boardWatch(el, path, myKey, emptyText, opts);
        return;
      }
      const reset = event.target.closest('[data-dev-reset]');
      if (reset && opts.teacher.resetUrl) {
        if (!window.confirm(i18nT("Reset this student's phone? The next phone or computer they use becomes theirs.")))
          return;
        reset.disabled = true;
        const response = await fetch(new URL(opts.teacher.resetUrl, getApiBase()), {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
          body: JSON.stringify({ reset: reset.dataset.devReset }),
        }).catch(() => null);
        toast(
          response?.ok
            ? 'Reset done. The student can now use their new phone or computer.'
            : 'Could not reset it. Check your internet and try again.',
          response?.ok ? 'success' : 'error'
        );
        boardWatch(el, path, myKey, emptyText, opts); // restarts polling at once (the old loop stops itself)
      }
    };
  const alive = () => el.boardWatch === token && el.isConnected && Boolean(el.closest('.view.active'));
  let lastSig = '';
  let wait = BOARD_POLL_MS;
  el.innerHTML = '<p class="muted">Loading…</p>';
  const tick = async () => {
    if (!alive()) return;
    if (!document.hidden) {
      try {
        const response = await fetch(new URL(path, getApiBase()), { cache: 'no-store', headers: opts.headers || {} });
        if (!alive()) return;
        if (response.status === 429)
          wait = Math.min(BOARD_POLL_MAX_MS, wait * 2); // throttled: back off instead of retrying fast
        else if (response.status === 404) {
          if (lastSig !== '404') {
            lastSig = '404';
            el.innerHTML = `<p class="muted">${escapeHTML(emptyText)}</p>`;
          }
        } else if (response.ok) {
          const text = await response.text();
          if (alive() && text === lastSig) wait = Math.min(BOARD_POLL_MAX_MS, Math.round(wait * 1.5));
          if (alive() && text !== lastSig) {
            wait = BOARD_POLL_MS;
            lastSig = text;
            latest = JSON.parse(text);
            if (opts.cacheId && typeof hwCacheResults === 'function') hwCacheResults(opts.cacheId, latest); // kept for the class gradebook
            // Class-list rows carry a student id; the names live only in the teacher's and students' browsers.
            if (opts.names && Array.isArray(latest.rows))
              latest.rows = latest.rows.map(row =>
                row.sid && opts.names[row.sid] ? { ...row, n: opts.names[row.sid] } : row
              );
            el.innerHTML = boardHTML(latest, myKey, opts);
          }
        }
      } catch {
        /* offline: keep what is on screen and try again */
      }
    }
    window.setTimeout(tick, wait);
  };
  tick();
}

// --- the read-only board page: #board=CODE ---
function openBoard(code) {
  state.boardOpen = { code };
  setView('board');
}

function renderBoardView() {
  const stage = $('#boardStage');
  if (!stage) return;
  const code = state.boardOpen?.code;
  if (!code) {
    stage.innerHTML =
      '<div class="panel"><h1>Leaderboard</h1><p>Open a leaderboard from your dashboard, or use a link from the host.</p></div>';
    return;
  }
  const title = boardRecent().find(item => item.code === code)?.title || 'Live leaderboard';
  stage.innerHTML = `<div class="panel"><h1>${escapeHTML(title)}</h1><p class="muted">Room ${escapeHTML(code)} · nicknames and points, updating live.</p><div id="boardLive"></div><div class="actions" style="margin-top:12px"><button class="button" id="boardCopy" aria-label="Copy link" title="Copy link">${ico('copy', 'ico-s')}</button><button class="button" id="boardBack">Back to dashboard</button></div></div>`;
  $('#boardCopy').addEventListener('click', () =>
    navigator.clipboard
      ?.writeText(boardLink(code))
      .then(() => toast('Link copied.', 'success'))
      .catch(() => toast('Could not copy the link.', 'error'))
  );
  $('#boardBack').addEventListener('click', () => setView('dashboard'));
  boardWatch(
    $('#boardLive'),
    `/api/board/${code}`,
    null,
    'This leaderboard is gone. Leaderboards are kept for 7 days, and only once a quiz has players.'
  );
}

// --- dashboard: leaderboards of recent live rooms ---
function renderRecentBoards() {
  const box = $('#recentBoards');
  if (!box) return;
  const list = boardRecent();
  box.hidden = !list.length;
  box.onclick = event => {
    const open = event.target.closest('[data-board-open]');
    if (open) openBoard(open.dataset.boardOpen);
  };
  box.innerHTML = list.length
    ? `<div class="head-row tight"><h2>Recent leaderboards</h2></div><div class="player-list">${list.map(item => `<div class="player-row"><span>${escapeHTML(item.title)}</span><span>${escapeHTML(boardWhen(item.at))} <button class="small-button" data-board-open="${escapeHTML(item.code)}">Open</button></span></div>`).join('')}</div><p class="muted">Kept for 7 days: nicknames and points only.</p>`
    : '';
}
