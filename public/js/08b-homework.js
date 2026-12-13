/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* Homework with a deadline. The quiz itself never touches a server:

   1. The teacher presses "Assign as homework" in the editor. The quiz (text only) is encrypted in the browser and stored with the
      share storage (POST /api/share, 12-share.js), and the link is short: location/#hw=sID.KEY. The key after the # never reaches a
      server, so the server only holds unreadable bytes. If the upload fails (offline), the link falls back to the old self-contained
      form location/#hw=CODE, the whole quiz compressed into the link. Old z/r links keep opening.
      Pictures travel inside the encrypted copy (short links only; the long fallback link cannot hold them).
   2. The teacher's browser registers the homework with the server (PUT /api/hw/ID): the SHA-256 of a secret teacher token (kept in this
      browser), the due date, practice on/off and the hash of a value derived from the link's key. From then on the server itself refuses
      results after the due date (plus 15 minutes), results from anyone without the link, raising a score in normal homework, and any
      delete or stop that does not carry the teacher token.
   3. A student opens the link, picks a nickname and plays on their own device (the normal solo play, `startLocalQuiz`). At the end the
      browser posts {nickname, points, per-question marks} to /api/hw/ID (`hwSubmit`).
   4. Results stay until 7 days after the due date. The teacher's Homework page shows them live with a per-question summary and a CSV
      download (`boardWatch`, 08c-board.js); classmates see nicknames and points only.

   The link still holds the answer key and the score is worked out by the student's own browser, so a determined student can cheat:
   this fits homework and practice, not a graded exam. */

const HW_KEY = 'skimquiz-homework'; // teacher: [{id, title, due, md, link, created, count}]
const hwDoneKey = id => `skimquiz-hw-done-${id}`; // student: {k, n, s, sent} already earned on this device
const hwPidKey = id => `skimquiz-hw-pid-${id}`; // student: random id that keeps one row per device on the board
const hwRunsKey = id => `skimquiz-hw-runs-${id}`; // student (unlimited practice): [{s, t, c, n, left}] newest first
const hwProgressKey = id => `skimquiz-hw-prog-${id}`; // student: where a run stopped (localProgress in js/06-local-play.js)
const hwPendingKey = id => `skimquiz-hw-pending-${id}`; // student: graded answers waiting for a connection

/* ---------- Progress that survives a lost connection or a closed tab ----------
   After every answer the run's position is saved on this device. For class-list homework it is also sent to the server, at most
   every 4 seconds (the last answer always follows) and whenever the page is hidden: compressed (gzip), then sealed with AES-GCM under a key made from the homework
   link's key and the student's code key, so the server stores a small blob it cannot read. Opening the link again, on this device
   or another one, carries on from the same question. Nothing is handed in until the student finishes or presses Exit. */
const HW_PROGRESS_EVERY_MS = 4000;
async function hwProgressCrypto(hw) {
  const raw = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`skimquiz-progress:${hw.key}:${hw.id}:${hw.sid}:${hw.code}`)
  );
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function hwSqueeze(bytes, squeeze) {
  const stream = new Blob([bytes])
    .stream()
    .pipeThrough(squeeze ? new CompressionStream('gzip') : new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function hwProgressSeal(hw, progress) {
  let body = new TextEncoder().encode(JSON.stringify(progress));
  let flag = 0;
  if (typeof CompressionStream === 'function') {
    try {
      body = await hwSqueeze(body, true);
      flag = 1;
    } catch {
      /* stored uncompressed */
    }
  }
  const plain = new Uint8Array(body.length + 1);
  plain[0] = flag;
  plain.set(body, 1);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await hwProgressCrypto(hw), plain)
  );
  const out = new Uint8Array(12 + cipher.length);
  out.set(iv);
  out.set(cipher, 12);
  return b64(out);
}
async function hwProgressOpen(hw, text) {
  const raw = unb64(text);
  const plain = new Uint8Array(
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, await hwProgressCrypto(hw), raw.slice(12))
  );
  const body = plain[0] === 1 ? await hwSqueeze(plain.slice(1), false) : plain.slice(1);
  return JSON.parse(new TextDecoder().decode(body));
}
const hwProgressServer = hw => Boolean(hw?.sid && hw.key && /^[0-9a-f]{64}$/.test(String(hw.code || '')));
async function hwProgressPost(hw, body, keepalive = false) {
  const response = await fetch(new URL(`/api/hw/${hw.id}`, getApiBase()), {
    method: 'POST',
    keepalive,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sid: hw.sid, code: hw.code, ...(hw.key ? { p: await hwProof(hw.key) } : {}), ...body }),
  });
  return response.ok ? response.json() : null;
}
// Sealing takes a few milliseconds, so it is done right after each answer; the upload waits up to HW_PROGRESS_EVERY_MS. When the page
// is hidden or closed (now = true) the newest sealed copy goes at once with keepalive, in the same moment, because a closing page
// cannot wait for anything.
function hwProgressSend(hw, blob, sig, keepalive = false) {
  hw.progAt = Date.now();
  hw.sentFor = sig;
  fetch(new URL(`/api/hw/${hw.id}`, getApiBase()), {
    method: 'POST',
    keepalive,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sid: hw.sid,
      code: hw.code,
      ...(hw.proofValue ? { p: hw.proofValue } : {}),
      op: 'progress',
      d: blob,
    }),
  })
    .then(response => {
      if (!response.ok) hw.sentFor = '';
    })
    .catch(() => {
      hw.sentFor = '';
    }); // kept on this device; sent with the next answer
}
function hwProgressSave(run, { now = false } = {}) {
  const hw = run?.homework;
  if (!hw || typeof localProgress !== 'function') return;
  const progress = { ...localProgress(run), sid: hw.sid || '' };
  hwSet(hwProgressKey(hw.id), progress);
  if (!hwProgressServer(hw)) return;
  const sig = JSON.stringify({ ...progress, t: 0, rem: 0 });
  if (now) {
    window.clearTimeout(hw.progTimer);
    if (hw.sealed && hw.sealedFor === sig) {
      if (hw.sentFor !== sig) hwProgressSend(hw, hw.sealed, sig, true);
      return;
    }
  }
  hwProgressSeal(hw, progress)
    .then(blob => {
      hw.sealed = blob;
      hw.sealedFor = sig;
      window.clearTimeout(hw.progTimer);
      const wait = now ? 0 : Math.max(0, HW_PROGRESS_EVERY_MS - (Date.now() - (hw.progAt || 0)));
      if (wait) hw.progTimer = window.setTimeout(() => hwProgressSend(hw, blob, sig), wait);
      else hwProgressSend(hw, blob, sig, now);
    })
    .catch(() => {
      /* this browser cannot seal: the copy on this device is enough */
    });
}
// The newer of this device's copy and the server's copy, for this student; null when there is nothing to carry on from.
async function hwProgressLoad(hw) {
  const local = hwGet(hwProgressKey(hw.id), null);
  let best = local && local.v === 1 && (local.sid || '') === (hw.sid || '') ? local : null;
  if (hwProgressServer(hw)) {
    try {
      const reply = await hwProgressPost(hw, { op: 'progress-get' });
      if (reply?.submitted) return null;
      if (reply?.d) {
        const remote = await hwProgressOpen(hw, reply.d);
        if (remote?.v === 1 && (!best || remote.t > best.t)) best = remote;
      }
    } catch {
      /* offline, or saved by an older version: this device's copy is used */
    }
  }
  return best && best.i > 0 ? best : null;
}
function hwProgressClear(id) {
  try {
    localStorage.removeItem(hwProgressKey(id));
  } catch {
    /* ignore */
  }
}

/* ---------- Hand-ins that wait for a connection ----------
   A hand-in that cannot reach the server stays on this device (the done entry, or hwPendingKey for graded answers) and its id goes
   in the outbox. js/01-core.js tries again when the page opens, when the browser comes back online and every 30 seconds while
   something is waiting, without the student doing anything. Homework with the phone check gets a fresh challenge first, so a late
   hand-in is still signed by the same phone. */
const HW_OUTBOX_KEY = 'skimquiz-hw-outbox';

/* ---------- Student: "My homework" (every homework opened on this device, with its state) ---------- */
const HW_MINE_KEY = 'skimquiz-hw-mine'; // student: [{id, t, d, o, c, at, p}] newest first, 30 at most
function hwMineRemember(hw, code) {
  if (!hw?.id || hw.error) return;
  const list = hwGet(HW_MINE_KEY, []).filter(item => item && item.id !== hw.id && item.d > Date.now() - 14 * 86400000);
  list.unshift({
    id: hw.id,
    t: hw.title,
    d: hw.due,
    o: hw.opens || 0,
    c: String(code).slice(0, 40000),
    at: Date.now(),
    p: hw.practice ? 1 : 0,
    g: hw.graded ? 1 : 0,
  });
  hwSet(HW_MINE_KEY, list.slice(0, 30));
}
// not started | started | handed in | missed | opens later
function hwMineState(item) {
  const done = hwGet(hwDoneKey(item.id), null);
  const runs = hwRuns(item.id);
  if (item.p && runs.length)
    return {
      k: 'done',
      text: `Practised ${runs.length} time${runs.length === 1 ? '' : 's'} · best ${hwBest(runs).toLocaleString()}`,
    };
  if (done)
    return { k: 'done', text: done.s != null ? `Handed in · ${Number(done.s).toLocaleString()} points` : 'Handed in' };
  if (Date.now() > item.d) return { k: 'missed', text: 'Not handed in, now closed' };
  if (item.o && Date.now() < item.o) return { k: 'later', text: `Opens ${hwWhen(item.o)}` };
  if (localStorage.getItem(hwProgressKey(item.id))) return { k: 'started', text: 'Started, not finished' };
  return { k: 'todo', text: 'Not started' };
}
function hwMineHTML() {
  const list = hwGet(HW_MINE_KEY, []).filter(item => item && item.d > Date.now() - 14 * 86400000);
  if (!list.length) return '';
  const order = { started: 0, todo: 1, later: 2, done: 3, missed: 4 };
  const rows = list
    .map(item => ({ item, st: hwMineState(item) }))
    .sort((a, b) => order[a.st.k] - order[b.st.k] || a.item.d - b.item.d);
  const todo = rows.filter(r => r.st.k === 'todo' || r.st.k === 'started').length;
  return `<div class="panel hw-mine" style="margin-bottom:16px"><h2>My homework</h2><p class="muted">${todo ? `${todo} to do.` : 'Nothing to do right now.'} Homework you opened on this device.</p>
    <ul class="hw-mine-list">${rows.map(({ item, st }) => `<li class="hw-mine-row is-${st.k}"><div><strong translate="no">${escapeHTML(item.t)}</strong><span class="muted small">${st.k === 'done' || st.k === 'missed' ? '' : `Due ${escapeHTML(hwWhen(item.d))} · `}${escapeHTML(st.text)}</span></div>${st.k === 'missed' && !item.g ? '' : `<button class="small-button" type="button" data-hw-mine="${escapeHTML(item.id)}">${st.k === 'done' ? 'See results' : st.k === 'started' ? 'Continue' : 'Open'}</button>`}</li>`).join('')}</ul></div>`;
}
document.addEventListener('click', event => {
  const button = event.target.closest('[data-hw-mine]');
  if (!button) return;
  const item = hwGet(HW_MINE_KEY, []).find(entry => entry.id === button.dataset.hwMine);
  if (item) homeworkOpenLink(item.c);
});
const hwOutbox = () => hwGet(HW_OUTBOX_KEY, []).filter(id => /^[\w-]{4,40}$/.test(String(id)));
function hwOutboxAdd(id) {
  const list = hwOutbox();
  if (!list.includes(id)) hwSet(HW_OUTBOX_KEY, [...list, id].slice(-30));
}
function hwOutboxRemove(id) {
  hwSet(
    HW_OUTBOX_KEY,
    hwOutbox().filter(x => x !== id)
  );
}
async function hwFreshChallenge(id, entry) {
  if (!entry.lock || !entry.sid) return entry.ch || '';
  try {
    const response = await fetch(new URL(`/api/hw/${id}`, getApiBase()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        check: 1,
        sid: entry.sid,
        code: entry.code,
        ...(entry.key ? { p: await hwProof(entry.key) } : {}),
        pub: (await deviceKey()).pub,
      }),
    });
    const reply = await response.json().catch(() => ({}));
    return reply.ch || entry.ch || '';
  } catch {
    return entry.ch || '';
  }
}
let hwFlushing = false;
async function hwFlushOutbox() {
  if (hwFlushing || navigator.onLine === false) return;
  hwFlushing = true;
  try {
    for (const id of hwOutbox()) {
      const pending = hwGet(hwPendingKey(id), null);
      if (pending) {
        pending.ch = await hwFreshChallenge(id, pending);
        const body = JSON.stringify({
          ...(pending.sid
            ? { sid: pending.sid, code: pending.code, ...(await hwLockFields(id, pending.sid, pending.ch)) }
            : { k: pending.k, n: pending.n }),
          a: pending.answers,
          ...(pending.key ? { p: await hwProof(pending.key) } : {}),
        });
        let response;
        try {
          response = await fetch(new URL(`/api/hw/${id}`, getApiBase()), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body,
          });
        } catch {
          continue;
        }
        const reply = await response.json().catch(() => ({}));
        if (response.ok && reply.result) {
          hwSet(hwDoneKey(id), {
            k: pending.k,
            n: pending.n,
            s: reply.result.s,
            sent: true,
            graded: true,
            result: reply.result,
            answers: pending.answers,
            items: [],
          });
          try {
            localStorage.removeItem(hwPendingKey(id));
          } catch {
            /* ignore */
          }
          hwOutboxRemove(id);
          hwProgressClear(id);
          toast(`Your homework "${String(pending.title || '').slice(0, 60)}" was handed in.`, 'success');
        } else if (response.status === 403 || response.status === 409) {
          try {
            localStorage.removeItem(hwPendingKey(id));
          } catch {
            /* ignore */
          }
          hwOutboxRemove(id);
          toast(reply.error || 'The server did not accept the saved answers.', 'error');
        }
        continue;
      }
      const entry = hwGet(hwDoneKey(id), null);
      if (!entry || entry.sent) {
        hwOutboxRemove(id);
        continue;
      }
      entry.ch = await hwFreshChallenge(id, entry);
      let response;
      try {
        response = await fetch(new URL(`/api/hw/${id}`, getApiBase()), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: await hwBody({ ...entry, hwId: id }),
        });
      } catch {
        continue;
      }
      if (response.ok) {
        entry.sent = true;
        hwSet(hwDoneKey(id), entry);
        hwOutboxRemove(id);
        const note = $('#hwSendNote');
        if (note) note.textContent = 'Your points are on the class leaderboard.';
        else toast('Your saved homework points were sent.', 'success');
      } else if (response.status === 403 || response.status === 409) hwOutboxRemove(id);
    }
  } finally {
    hwFlushing = false;
  }
}
const HW_LINK_MAX = 30000; // characters; longer links break in chat apps and some browsers
const HW_MD_MAX = 250000; // characters of quiz text (pictures not counted)
const hwTextLength = md => String(md).replace(/\]\(data:(?:image|audio|video)\/[^)\s]+\)/g, '](img)').length;
const hwTeacherHeaders = item => (item?.token ? { 'x-delete-token': item.token } : {});

// Registers a homework with the server so that only this browser can stop it or delete its results (see the note at the top).
async function hwRegister(item, extra = {}) {
  if (!item?.token || item.reg) return true;
  try {
    const response = await fetch(`${getApiBase()}/api/hw/${item.id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        del: await sha256Hex(item.token),
        due: item.due,
        ...(item.opens ? { open: item.opens } : {}),
        practice: Boolean(item.practice),
        proof: item.proofHash || '',
        n: item.qn || 0,
        ...extra,
      }),
    });
    if (!response.ok) return false;
    item.reg = true;
    hwSet(
      HW_KEY,
      hwGet(HW_KEY, []).map(entry => (entry.id === item.id ? { ...entry, reg: true } : entry))
    );
    return true;
  } catch {
    return false;
  }
}

// One character per question of the quiz file, in file order: 1 right, 0 wrong or unanswered, - not in this run (random pick).
function hwMarks(run) {
  const questions = run?.questions;
  const answers = run?.exam ? run.exam.answers : run?.log;
  if (!Array.isArray(questions) || !questions.length || !Array.isArray(answers)) return undefined;
  const at = (question, index) => (Number.isInteger(question.orig) ? question.orig : index);
  const total = Math.min(200, Math.max(run.quiz?.questions?.length || 0, ...questions.map((q, i) => at(q, i) + 1)));
  const out = Array(total).fill('-');
  questions.forEach((question, index) => {
    const i = at(question, index);
    if (i < total) out[i] = answers[index] != null && choiceOk(question, answers[index]) ? '1' : '0';
  });
  return out.join('');
}

const hwWhen = time => DATE_TIME_FMT.format(new Date(time));

// --- packing: JSON -> (gzip) -> base64url ---
async function hwPack(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  if (typeof CompressionStream === 'function') {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
    return `z${b64(await new Response(stream).arrayBuffer())}`;
  }
  return `r${b64(bytes)}`;
}

async function hwUnpack(text) {
  if (text[0] === 'z' && typeof DecompressionStream !== 'function')
    throw new Error('This browser cannot open compressed homework links. Update it or use another browser.');
  try {
    const bytes = unb64(text.slice(1));
    if (text[0] === 'r') return JSON.parse(new TextDecoder().decode(bytes));
    if (text[0] !== 'z') throw new Error('bad kind');
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return JSON.parse(new TextDecoder().decode(await new Response(stream).arrayBuffer()));
  } catch {
    throw new Error('This homework link is damaged. Ask your teacher to send it again.');
  }
}

// --- short links: the quiz is encrypted here and stored with the share storage; the key stays in the link's # part ---
async function hwStore(data) {
  await ensureShare();
  const { body, keyText } = await encryptBundle({ md: data.m, hw: data });
  const response = await fetch(`${getApiBase()}/api/share`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body,
  });
  const reply = await response.json().catch(() => ({}));
  if (!response.ok || !reply.id) throw new Error(reply.error || String(response.status));
  return { id: reply.id, key: keyText, token: reply.token };
}

async function hwFetch(code) {
  const [, id, keyText] = code.match(/^s([a-z2-9]{9})\.([\w-]{22})$/) || [];
  if (!id) throw new Error('This homework link is damaged. Ask your teacher to send it again.');
  await ensureShare();
  let response;
  try {
    response = await fetch(`${getApiBase()}/api/share/${id}`);
  } catch {
    throw new Error('Could not reach the server. Opening homework needs an internet connection.');
  }
  if (response.status === 404) throw new Error('This homework was removed by the teacher.');
  if (!response.ok) throw new Error('This homework could not be loaded. Try again in a minute.');
  const bundle = await decryptBundle(new Uint8Array(await response.arrayBuffer()), keyText);
  return bundle.hw;
}

// --- teacher: the same homework again (new dates, same class and settings). Opens the homework settings with everything filled
// in except the dates; the teacher checks them and presses "Assign homework". The old homework and its results stay as they are.
async function homeworkAgain(item) {
  await ensureEditor();
  const record = item.quizId ? await getQuizRecord(item.quizId) : null;
  state.editingId = record ? record.id : null;
  state.editorReturn = null;
  setView('make');
  loadEditor(
    record ? record.raw : item.md,
    `${
      String(item.title)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-') || 'homework'
    }.md`,
    true
  );
  refreshHomeworkClasses();
  const dlg = $('#quizSettingsDialog');
  if (typeof qsSync === 'function') qsSync();
  if (typeof dlg?.showModal === 'function' && !dlg.open) dlg.showModal();
  if (typeof qsShowTab === 'function') qsShowTab('homework');
  const set = (sel, on) => {
    const box = $(sel);
    if (box) box.checked = Boolean(on);
  };
  if ($('#hwClass'))
    $('#hwClass').value = item.classId && classesGet().some(c => c.id === item.classId) ? item.classId : '';
  set('#hwPractice', item.practice);
  set('#hwGraded', item.graded);
  set('#hwLock', item.lock && $('#hwClass')?.value);
  if ($('#hwOpens')) $('#hwOpens').value = '';
  if ($('#hwDue')) {
    $('#hwDue').value = '';
    refreshHomeworkDue();
  }
  refreshAntiCheatState();
  $('#hwDue')?.focus();
  toast('Same quiz, class and settings. Pick the new dates, then press Assign homework.');
}

// --- teacher: create the link ---
async function homeworkAssign() {
  refreshHomeworkDue();
  const due = new Date($('#hwDue').value).getTime();
  const opensRaw = $('#hwOpens')?.value ? new Date($('#hwOpens').value).getTime() : 0;
  const opens = Number.isFinite(opensRaw) && opensRaw > Date.now() + 60000 ? opensRaw : 0;
  if (opens && opens > due - 10 * 60000)
    return toast('The opening time must be at least 10 minutes before the due date.', 'error');
  if (!Number.isFinite(due) || due < Date.now() + HW_MIN_LEAD_MS)
    return toast('Choose a due date at least 10 minutes from now.', 'error');
  if (due > Date.now() + HW_MAX_LEAD_MS)
    return toast('Homework can stay open for 14 days at most. Choose an earlier due date.', 'error');
  const saved = await saveCurrentQuiz();
  if (!saved) return;
  if (saved.parsed.type !== 'quiz' && saved.parsed.type !== 'passage')
    return toast('Homework works for quizzes and reading passages.', 'error');
  if (hwTextLength(saved.raw) > HW_MD_MAX)
    return toast('This quiz is too long for a homework link. Split it into two quizzes.', 'error');
  const practice = Boolean($('#hwPractice')?.checked);
  const graded = Boolean($('#hwGraded')?.checked);
  const first = classesGet().find(c => c.id === $('#hwClass')?.value) || null;
  // "Also give it to": the same homework for more classes, each with its own link, codes and results.
  const more = first
    ? $$('#hwMoreClasses input:checked')
        .map(box => classesGet().find(c => c.id === box.value))
        .filter(c => c && c.id !== first.id)
    : [];
  const klasses = first ? [first, ...more] : [null];
  const made = [];
  for (const klass of klasses) {
    if (klasses.length > 1) toast(`Assigning to ${klass.name}…`);
    const one = await homeworkAssignOne(saved, klass, {
      due,
      opens,
      practice,
      graded,
      lock: Boolean($('#hwLock')?.checked),
    });
    if (!one) break;
    made.push(one);
  }
  if (!made.length) return;
  state.hw = { selected: made[0].item.id };
  state.hwOpen = null;
  setView('homework');
  if (made.length === 1)
    navigator.clipboard
      ?.writeText(made[0].link)
      .then(() =>
        toast('Homework link copied. Send it to your students. Keep using this browser to manage it.', 'success')
      )
      .catch(() => {});
  else
    toast(
      `Assigned to ${made.length} classes. Each class has its own link: copy it from the class's assignment below.`,
      'success'
    );
}

const hwFail = (message, kind) => {
  toast(message, kind);
  return null;
};

// Makes one homework (one link, one set of results) for one class, or for anyone with the link when klass is null.
async function homeworkAssignOne(saved, klass, opts) {
  const { due, opens, practice, graded } = opts;
  const hasPictures = /\]\((?:img:|data:)/.test(saved.raw);
  const id = makeId();
  // Graded homework and class lists need the server: the answer key and the code checks live there.
  const needsServer = hasPictures || graded || Boolean(klass);
  let parts = null;
  if (graded) {
    try {
      parts = hwGradedParts(saved.raw, saved.parsed);
    } catch (error) {
      return hwFail(error.message, 'error');
    }
  }
  const data = { v: 1, id, t: saved.parsed.title, d: due, m: parts ? parts.studentMd : saved.raw };
  if (practice) data.p = 1;
  if (opens) data.o = opens;
  if (graded) data.g = 1;
  if (klass) data.cv = 2;
  if (klass)
    data.r = klass.students.map(s => ({ i: s.id, n: s.name, ...([50, 100].includes(s.extra) ? { x: s.extra } : {}) }));
  const lock = Boolean(klass && opts.lock);
  if (lock) data.l = 1;
  let link;
  let stored = null;
  try {
    if (hasPictures) {
      // Pictures go inside the encrypted copy on the server, so students on any device see them.
      const { text, missing } = await inlineAllMedia(data.m);
      if (missing)
        toast(
          `${missing} picture${missing === 1 ? ' was' : 's were'} not found on this device and will be missing.`,
          'error'
        );
      stored = await hwStore({ ...data, m: text });
    } else stored = await hwStore(data);
    link = `${location.origin}/#hw=s${stored.id}.${stored.key}`;
  } catch (error) {
    if (needsServer)
      return hwFail(
        `Could not upload the homework${error?.message && !/^\d+$/.test(error.message) ? `: ${error.message}` : ''}. ${graded ? 'Graded homework' : klass ? 'Homework for a class' : 'Homework with pictures'} needs the server; try again when you are online.`,
        'error'
      );
    try {
      link = `${location.origin}/#hw=${await hwPack(data)}`;
    } catch (packError) {
      return hwFail(`Could not build the link: ${packError.message}`, 'error');
    }
    if (link.length > HW_LINK_MAX)
      return hwFail('This quiz is too long for a homework link. Split it into two quizzes.', 'error');
    toast('Could not reach the server, so the whole quiz is packed into a long link.');
  }
  const token = Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, '0')).join('');
  const proofHash = stored ? await sha256Hex(await hwProof(stored.key)) : '';
  const qn = Math.min(200, saved.parsed.questions?.length || 0);
  const item = {
    id,
    quizId: saved.id,
    title: saved.parsed.title,
    type: saved.parsed.type,
    practice,
    due,
    md: saved.raw,
    link,
    created: Date.now(),
    count: contentCount(saved.parsed),
    share: stored ? { id: stored.id, token: stored.token } : null,
    token,
    proofHash,
    qn,
    reg: false,
    ...(opens ? { opens } : {}),
    graded,
    lock,
    ...(klass ? { classId: klass.id, className: klass.name, roster: data.r } : {}),
  };
  const extra = {};
  if (klass) {
    toast('Preparing the class codes…');
    extra.roster = Object.fromEntries(
      await Promise.all(klass.students.map(async s => [s.id, await studentCodeKey(id, s.id, s.code)]))
    );
    extra.rv = 2;
  }
  if (parts) extra.key = parts.key;
  if (lock) extra.lock = true;
  if (!(await hwRegister(item, extra)) && needsServer && (graded || klass)) {
    fetch(`${getApiBase()}/api/share/${stored.id}`, {
      method: 'DELETE',
      headers: { 'x-delete-token': stored.token },
    }).catch(() => {});
    return hwFail('The server did not accept the homework, so it was not assigned. Try again in a minute.', 'error');
  }
  const list = hwGet(HW_KEY, []);
  list.unshift(item);
  countTeacherUse();
  if (!hwSet(HW_KEY, list.slice(0, 50)))
    toast('The link was made, but this browser would not keep the assignment. Copy the link now.', 'error');
  return { item, link };
}

// --- student: open the link ---
async function homeworkOpenLink(code) {
  try {
    const data = code[0] === 's' ? await hwFetch(code) : await hwUnpack(code);
    if (
      data?.v !== 1 ||
      !/^[\w-]{4,40}$/.test(String(data.id)) ||
      typeof data.m !== 'string' ||
      hwTextLength(data.m) > HW_MD_MAX ||
      !Number.isFinite(data.d)
    )
      throw new Error('This homework link is damaged.');
    const quiz = parseMarkdownQuiz(data.m);
    if (quiz.type !== 'quiz' && quiz.type !== 'passage') throw new Error('This link is not a quiz.');
    const key = code[0] === 's' ? code.split('.')[1] : '';
    const roster = Array.isArray(data.r)
      ? data.r
          .filter(s => s && /^[a-z0-9]{6}$/.test(String(s.i)) && typeof s.n === 'string')
          .slice(0, 200)
          .map(s => ({ i: s.i, n: cleanStudentName(s.n), ...([50, 100].includes(s.x) ? { x: s.x } : {}) }))
      : null;
    state.hwOpen = {
      id: String(data.id),
      title: String(data.t || quiz.title).slice(0, 120),
      type: quiz.type,
      practice: data.p === 1,
      due: data.d,
      md: data.m,
      count: contentCount(quiz),
      key,
      points: pointsRuleText(quiz.game),
      graded: data.g === 1,
      roster: roster?.length ? roster : null,
      lock: data.l === 1 && Boolean(roster?.length),
      cv: data.cv === 2 ? 2 : 1,
      opens: Number.isFinite(data.o) && data.o > 0 ? data.o : 0,
    };
    hwMineRemember(state.hwOpen, code);
  } catch (error) {
    state.hwOpen = { error: error.message || 'This homework link could not be opened.' };
  }
  setView('homework');
}

function renderHomework() {
  if (!$('#homeworkStage')) return;
  if (state.hwOpen) renderHomeworkStudent();
  else renderHomeworkTeacher();
}

const hwRuns = id => {
  const list = hwGet(hwRunsKey(id), []);
  return Array.isArray(list) ? list.filter(r => r && Number.isFinite(r.s) && Number.isFinite(r.t)) : [];
};
const hwBest = runs => runs.reduce((best, r) => (r.left ? best : Math.max(best, r.s)), 0);

// Unlimited practice: every run kept on this device, newest first, with the best one marked.
function hwHistoryHTML(id) {
  const runs = hwRuns(id);
  if (!runs.length) return '';
  const best = hwBest(runs);
  const rows = runs
    .map(r => {
      const isBest = !r.left && r.s === best && best > 0;
      const score = `${Number.isFinite(r.c) && Number.isFinite(r.n) ? `${r.c}/${r.n} · ` : ''}${r.s.toLocaleString()}`;
      return `<li${isBest ? ' class="hw-run-best"' : ''}><span>${escapeHTML(DATE_TIME_FMT.format(new Date(r.t)))}</span><span class="hw-run-sc"><span>${score}</span><span>pts</span>${r.left ? '<span>left early</span>' : isBest ? '<span>best</span>' : ''}</span></li>`;
    })
    .join('');
  return `<div class="panel hw-history"><h2>Your previous runs</h2><p class="muted">Best: ${best.toLocaleString()} points · ${runs.length} run${runs.length === 1 ? '' : 's'} saved on this device</p><ul class="hw-runs">${rows}</ul></div>`;
}

// The student's own score and the live class board. `entry` = {k, n, s, sent}.
function homeworkDoneHTML(entry, hw) {
  if (hw?.practice) {
    return `<div class="panel"><h2>This run: ${(entry.last ?? entry.s).toLocaleString()} points</h2><p>Your best: <strong>${entry.s.toLocaleString()}</strong></p><p class="muted" id="hwSendNote">${entry.sent ? 'Your best score is on the class leaderboard.' : 'Sending your best score to the leaderboard…'}</p><div class="actions" style="margin-top:12px"><button class="button button-primary" id="hwAgain" type="button">Practice again</button></div></div>${hwHistoryHTML(hw.id)}<div class="panel" style="margin-top:16px"><div id="hwBoard"></div></div>`;
  }
  return `<div class="panel"><h2>Your points: ${entry.s.toLocaleString()}</h2><p class="muted" id="hwSendNote">${entry.sent ? 'Your nickname and points are on the class leaderboard.' : 'Sending your points to the leaderboard…'}</p><div id="hwBoard"></div></div>`;
}

function hwPid(id) {
  let pid = hwGet(hwPidKey(id), '');
  if (!/^[\w-]{8,40}$/.test(pid)) {
    pid = makeId();
    hwSet(hwPidKey(id), pid);
  }
  return pid;
}

// Posts the student's nickname and points. A failure leaves a button to try again; the score stays on this device meanwhile.
const hwBody = async entry =>
  JSON.stringify({
    ...(entry.sid
      ? {
          sid: entry.sid,
          code: entry.code,
          ...(await hwLockFields(state.hwOpen?.id || entry.hwId, entry.sid, entry.ch)),
        }
      : { k: entry.k, n: entry.n }),
    s: entry.s,
    ...(entry.r ? { r: entry.r } : {}),
    ...(entry.key ? { p: await hwProof(entry.key) } : {}),
    ...(entry.best ? { b: 1 } : {}),
  });

async function hwSubmit(id, entry) {
  const note = () => $('#hwSendNote');
  try {
    const response = await fetch(new URL(`/api/hw/${id}`, getApiBase()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: await hwBody(entry),
    });
    if (response.status === 403) {
      // Closed (past the due date) or refused: trying again will not help, so say why instead of offering a retry.
      const reply = await response.json().catch(() => ({}));
      if (note())
        note().textContent =
          reply.error === 'This homework is closed.'
            ? 'This homework closed before your points arrived, so they are not on the leaderboard.'
            : reply.error || 'The leaderboard refused your points.';
      return;
    }
    if (!response.ok) throw new Error(String(response.status));
    entry.sent = true;
    hwSet(hwDoneKey(id), entry);
    hwOutboxRemove(id);
    if (note())
      note().textContent = state.hwOpen?.practice
        ? 'Your best score is on the class leaderboard.'
        : 'Your nickname and points are on the class leaderboard.';
  } catch {
    hwOutboxAdd(id);
    if (note()) {
      note().innerHTML =
        'No connection right now. Your points are saved on this phone and will be sent by themselves when the connection is back. <button class="small-button" id="hwRetry">Send now</button>';
      $('#hwRetry')?.addEventListener('click', () => {
        note().textContent = 'Sending…';
        hwSubmit(id, entry);
      });
    }
  }
}

function homeworkShowDone(id, entry, mount, hw) {
  mount.insertAdjacentHTML('beforeend', homeworkDoneHTML(entry, hw));
  $('#hwAgain')?.addEventListener('click', () => {
    state.localRun = null;
    setView('homework');
  });
  boardWatch($('#hwBoard'), `/api/hw/${id}`, entry.k, 'The leaderboard is empty.', {
    names: hwRosterNames(state.hwOpen),
  });
  if (!entry.sent) hwSubmit(id, entry);
}

function hwCardMeta(item, tone = 0) {
  const peek = peekCardMeta(item?.md || '');
  const type = item?.type || peek.rawType || 'quiz';
  const rec = {
    ...peek,
    type,
    questionCount: item?.count || 0,
    secondsPerQuestion: peek.rawSeconds >= 0 ? peek.rawSeconds : 20,
    draft: false,
  };
  const kind = cardKindInfo(rec, tone);
  return { kind, chips: cardDetailChips(rec) };
}

// Who is playing: a name from the teacher's class list plus the student's personal code, or a free nickname.
function hwWhoHTML(hw, last) {
  if (hw.roster) {
    return `<div><label class="field" for="hwSid">Your name</label><select id="hwSid" style="width:100%" required><option value="">Choose your name</option>${hw.roster.map(s => `<option value="${escapeHTML(s.i)}">${escapeHTML(s.n)}</option>`).join('')}</select></div>
      <div><label class="field" for="hwCode">Your code (from your teacher)</label><input id="hwCode" class="code-input" style="width:100%" maxlength="6" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="K7M2PX" required></div>
      ${hw.lock ? '<p class="muted small">Your teacher sees a random label for the phone or computer you use, nothing personal. Using a different one later is fine: your work still counts, and your teacher sees a note about it.</p>' : ''}`;
  }
  return `<div><label class="field" for="hwName">Your nickname</label><input id="hwName" style="width:100%" maxlength="24" placeholder="e.g. Alex" value="${escapeHTML(last)}" required></div>`;
}
const hwStartNote = hw =>
  hw.graded
    ? `You play on this device. Nothing is marked while you play: when you finish, the server marks your answers${hw.practice ? ' (practise as often as you like; your best result counts)' : '. You can hand in once'}. Right answers are shown after the due date.`
    : `You play on this device. When you finish, your ${hw.roster ? 'name' : 'nickname'} and points go on the class leaderboard. You can play once.`;

function renderHomeworkStudent() {
  const hw = state.hwOpen;
  const stage = $('#homeworkStage');
  const teacherButton =
    '<div class="actions" style="margin-top:16px"><button class="button" id="hwTeacherView">Open my homework list</button></div>';
  if (hw.error) {
    stage.innerHTML = `<div class="panel"><h1>Homework</h1><p>${escapeHTML(hw.error)}</p>${teacherButton}</div>`;
  } else {
    const done = hwGet(hwDoneKey(hw.id), null);
    const doneEntry = done && typeof done === 'object' && typeof done.k === 'string' ? done : null;
    const closed = Date.now() > hw.due;
    const { kind, chips } = hwCardMeta(hw);
    const details = [
      kind.label,
      `${hw.count} question${hw.count === 1 ? '' : 's'}`,
      ...chips,
      ...(hw.practice ? ['unlimited practice'] : []),
      `due ${hwWhen(hw.due)}`,
    ].join(' · ');
    const head = `<h1>${escapeHTML(hw.title)}</h1><p class="muted">${escapeHTML(details)}</p>${hw.points ? `<p class="points-rule">Points: ${escapeHTML(hw.points)}</p>` : ''}`;
    if (hw.practice) {
      const history = hwHistoryHTML(hw.id);
      if (closed) {
        stage.innerHTML = `<div class="panel">${head}<p><strong>This homework closed on ${escapeHTML(hwWhen(hw.due))}.</strong> Ask your teacher for a new link.</p></div>${history}${teacherButton}`;
      } else {
        let last = '';
        try {
          last = localStorage.getItem('skimquiz-hw-name') || '';
        } catch {
          /* no storage */
        }
        stage.innerHTML = `<form class="panel" id="hwStartForm">${head}${hwWhoHTML(hw, last)}<p class="muted">Practice as many times as you like. Every run is saved on this device, and the class leaderboard keeps your best score.</p><button class="button button-primary" type="submit">${hwRuns(hw.id).length ? 'Practice again' : 'Start homework'}</button></form>${history}${teacherButton}`;
        $('#hwStartForm').addEventListener('submit', event => {
          event.preventDefault();
          homeworkStart();
        });
      }
    } else if (!doneEntry && hwGet(hwPendingKey(hw.id), null)) {
      stage.innerHTML = `<div class="panel">${head}<h2>Saved on this phone</h2><p>Your answers are kept on this device and will be handed in by themselves as soon as there is a connection.</p><div class="actions"><button class="button button-primary" id="hwPendingTry" type="button">Try now</button></div></div>${teacherButton}`;
      $('#hwPendingTry').addEventListener('click', async event => {
        event.target.disabled = true;
        await hwFlushOutbox();
        renderHomeworkStudent();
      });
    } else if (!doneEntry && !closed && hw.opens && Date.now() < hw.opens) {
      stage.innerHTML = `<div class="panel hw-wait">${head}<h2>Opens ${escapeHTML(hwWhen(hw.opens))}</h2><div class="hw-countdown" id="hwOpensIn" role="timer" aria-live="off" translate="no"></div><p>Your teacher set a start time. Keep this page open: the Start button appears by itself.</p></div>${teacherButton}`;
      const two = n => String(n).padStart(2, '0');
      const tick = () => {
        const box = $('#hwOpensIn');
        if (state.hwOpen !== hw || !box) return;
        const left = hw.opens - Date.now();
        if (left <= 0) {
          renderHomeworkStudent();
          return;
        }
        const total = Math.ceil(left / 1000);
        const d = Math.floor(total / 86400);
        const h = Math.floor((total % 86400) / 3600);
        box.textContent = `${d ? `${d}d ` : ''}${two(h)}:${two(Math.floor((total % 3600) / 60))}:${two(total % 60)}`;
        window.setTimeout(tick, 1000 - (Date.now() % 1000) + 5); // on the second, so it never skips one
      };
      tick();
    } else if (doneEntry?.graded) {
      stage.innerHTML = `<div class="panel">${head}</div>${hwGradedResultHTML(hw, doneEntry)}<div class="panel" style="margin-top:16px"><div id="hwBoard"></div></div>${teacherButton}`;
      hwBindGradedResult(hw, doneEntry, stage);
      boardWatch($('#hwBoard'), `/api/hw/${hw.id}`, doneEntry.k, 'The leaderboard is empty.', {
        names: hwRosterNames(hw),
      });
    } else if (doneEntry) {
      stage.innerHTML = `<div class="panel">${head}<p>${doneEntry.left ? 'You left this homework early. Your points so far were sent to the leaderboard.' : 'You already finished this homework on this device.'}</p></div><div id="hwDoneMount"></div>${teacherButton}`;
      homeworkShowDone(hw.id, doneEntry, $('#hwDoneMount'));
    } else if (closed) {
      stage.innerHTML = `<div class="panel">${head}<p><strong>This homework closed on ${escapeHTML(hwWhen(hw.due))}.</strong> Ask your teacher for a new link.</p></div>${teacherButton}`;
    } else {
      let last = '';
      try {
        last = localStorage.getItem('skimquiz-hw-name') || '';
      } catch {
        /* no storage */
      }
      const saved = hwGet(hwProgressKey(hw.id), null);
      const carry =
        saved?.v === 1 && saved.i > 0
          ? `<p class="hw-carry"><strong>You stopped at question ${Math.min(saved.i + 1, saved.o.length)} of ${saved.o.length}.</strong> Your answers so far are saved; you carry on from there.</p>`
          : '';
      stage.innerHTML = `<form class="panel" id="hwStartForm">${head}${hwWhoHTML(hw, last)}${carry}<p class="muted">${hwStartNote(hw)}</p><button class="button button-primary" type="submit">${carry ? 'Continue homework' : 'Start homework'}</button></form>${teacherButton}`;
      $('#hwStartForm').addEventListener('submit', event => {
        event.preventDefault();
        homeworkStart();
      });
    }
  }
  $('#hwTeacherView')?.addEventListener('click', () => {
    state.hwOpen = null;
    renderHomework();
  });
}

async function homeworkStart() {
  const hw = state.hwOpen;
  let name = '';
  let sid = '';
  let code = '';
  if (hw.roster) {
    sid = $('#hwSid').value;
    code = $('#hwCode').value.trim().toUpperCase();
    name = hw.roster.find(s => s.i === sid)?.n || '';
    if (!sid) return toast('Choose your name.', 'error');
    if (!/^[A-Z0-9]{6}$/.test(code)) return toast('Type the 6-character code your teacher gave you.', 'error');
    if (hw.cv === 2) {
      try {
        code = await studentCodeKey(hw.id, sid, code);
      } catch {
        return toast('This browser cannot check codes. Update it, or try another browser.', 'error');
      }
    }
  } else {
    name = $('#hwName').value.trim().slice(0, 24);
    if (!name) return toast('Enter a nickname.', 'error');
    try {
      localStorage.setItem('skimquiz-hw-name', name);
    } catch {
      /* no storage */
    }
  }
  if (Date.now() > hw.due || (hw.opens && Date.now() < hw.opens)) {
    renderHomeworkStudent();
    return;
  }
  let challenge = '';
  if (hw.roster || hw.graded) {
    // Checked before playing, so nobody plays a whole quiz and only then learns the code was wrong or it was already handed in.
    // With one phone per student, another device is let in too; the teacher sees a flag, and the student is told so honestly.
    const button = $('#hwStartForm button[type=submit]');
    if (button) button.disabled = true;
    try {
      const response = await fetch(new URL(`/api/hw/${hw.id}`, getApiBase()), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          check: 1,
          ...(sid ? { sid, code } : { k: hwPid(hw.id) }),
          ...(hw.key ? { p: await hwProof(hw.key) } : {}),
          ...(hw.lock ? { pub: (await deviceKey()).pub } : {}),
        }),
      });
      const reply = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(reply.error || 'The homework could not be checked. Try again.');
      challenge = reply.ch || '';
      if (reply.other)
        toast(
          'You are on a different phone or computer than the first time. That is fine: your work counts, and your teacher will see a note about it.'
        );
      if (reply.submitted) throw new Error(`${name ? `${name}, you` : 'You'} already handed in this homework.`);
    } catch (error) {
      if (button) button.disabled = false;
      return toast(
        error.message === 'Failed to fetch'
          ? 'Could not reach the server. This homework needs an internet connection.'
          : error.message,
        'error'
      );
    }
  }
  // Pictures arrive inside the quiz text; they are kept in this browser's picture store like any imported quiz.
  if (/\]\(data:(image|audio|video)\//.test(hw.md)) {
    try {
      hw.md = await absorbInlineImages(hw.md);
    } catch (error) {
      toast(error.message || 'Pictures could not be saved on this device.', 'error');
    }
  }
  // Extra time comes only from the teacher's class list, never from the student's own setting.
  const resume = await hwProgressLoad({ id: hw.id, key: hw.key || '', sid, code });
  startLocalQuiz({ raw: hw.md }, { extra: (sid && hw.roster?.find(s => s.i === sid)?.x) || 0, resume });
  const run = state.localRun;
  if (!run) return;
  keepAwake(true);
  run.homework = {
    id: hw.id,
    title: hw.title,
    due: hw.due,
    name,
    practice: Boolean(hw.practice),
    startedAt: Date.now(),
    key: hw.key || '',
    graded: Boolean(hw.graded),
    md: hw.md,
    ...(sid ? { sid, code } : {}),
    ...(challenge ? { ch: challenge } : {}),
  };
  if (run.homework.key) run.homework.proofValue = await hwProof(run.homework.key); // ready for a save while the page closes
  $('#playModeLabel').textContent = 'HOMEWORK';
  if (run.resumed)
    toast(
      `Welcome back. Carrying on from question ${Math.min(run.index + 1, run.questions.length)} of ${run.questions.length}.`,
      'success'
    );
}

// Saves one finished or abandoned practice run in this device's history (newest first, 50 at most).
function hwSaveRun(hw, run, left) {
  const runs = hwRuns(hw.id);
  const total = Array.isArray(run.questions) ? run.questions.length : null;
  runs.unshift({
    s: Math.max(0, Math.round(run.score || 0)),
    t: Date.now(),
    c: Number.isFinite(run.correct) ? run.correct : null,
    n: total,
    left: Boolean(left),
  });
  hwSet(hwRunsKey(hw.id), runs.slice(0, 50));
  return runs;
}

// The student left before finishing. Unlimited practice: the run is only added to their history. Otherwise the points so far go
// on the leaderboard, marked "(left)", and the homework counts as played.
function homeworkQuit(run) {
  const hw = run?.homework;
  if (!hw) return;
  hwProgressClear(hw.id);
  if (hw.graded) {
    homeworkFinishGraded(run, true).catch(() => {});
    return;
  }
  if (hw.practice) {
    hwSaveRun(hw, run, true);
    return;
  }
  if (hwGet(hwDoneKey(hw.id), null)) return;
  keepAwake(false);
  const entry = {
    k: hw.sid ? `roster-${hw.sid}` : hwPid(hw.id),
    ...(hw.sid ? { sid: hw.sid, code: hw.code, ch: hw.ch, hwId: hw.id, lock: Boolean(state.hwOpen?.lock) } : {}),
    n: `${hw.name.slice(0, 17)} (left)`.slice(0, 24),
    s: Math.max(0, Math.round(run.score || 0)),
    r: hwMarks(run),
    key: hw.key || '',
    sent: false,
    left: true,
  };
  hwSet(hwDoneKey(hw.id), entry);
  hwBody(entry)
    .then(body =>
      fetch(new URL(`/api/hw/${hw.id}`, getApiBase()), {
        method: 'POST',
        keepalive: true,
        headers: { 'content-type': 'application/json' },
        body,
      })
    )
    .then(response => {
      if (response.ok) {
        entry.sent = true;
        hwSet(hwDoneKey(hw.id), entry);
      } else if (response.status >= 500) hwOutboxAdd(hw.id);
    })
    .catch(() => hwOutboxAdd(hw.id));
}

// Called by renderLocalResults at the end of a homework run.
function homeworkFinish(run) {
  const hw = run.homework;
  keepAwake(false);
  hwProgressClear(hw.id);
  const marks = hwMarks(run);
  if (hw.practice) {
    const before = hwBest(hwRuns(hw.id));
    const runs = hwSaveRun(hw, run, false);
    const best = hwBest(runs);
    // Only a new best needs sending; the leaderboard row keeps the highest score it has seen.
    const prev = hwGet(hwDoneKey(hw.id), null);
    const entry = {
      k: hw.sid ? `roster-${hw.sid}` : hwPid(hw.id),
      ...(hw.sid ? { sid: hw.sid, code: hw.code, ch: hw.ch, hwId: hw.id, lock: Boolean(state.hwOpen?.lock) } : {}),
      n: hw.name,
      s: best,
      last: runs[0].s,
      best: true,
      key: hw.key || '',
      ...(runs[0].s >= best && marks ? { r: marks } : prev?.r ? { r: prev.r } : {}),
      sent: !(runs[0].s > before) && Boolean(prev?.sent),
    };
    hwSet(hwDoneKey(hw.id), entry);
    homeworkShowDone(hw.id, entry, $('#playStage'), { id: hw.id, practice: true });
    return;
  }
  const entry = {
    k: hw.sid ? `roster-${hw.sid}` : hwPid(hw.id),
    ...(hw.sid ? { sid: hw.sid, code: hw.code, ch: hw.ch, hwId: hw.id, lock: Boolean(state.hwOpen?.lock) } : {}),
    n: hw.name,
    s: run.score,
    r: marks,
    key: hw.key || '',
    sent: false,
  };
  hwSet(hwDoneKey(hw.id), entry);
  homeworkShowDone(hw.id, entry, $('#playStage'), { id: hw.id });
}

// --- teacher: homework library (cards) + separate Details view per assignment ---
// The teacher key, explained for people who are not programmers. Shown on every homework's details page.
function hwKeyBoxHTML(item) {
  const until = hwWhen(item.due + 7 * 24 * 3600 * 1000);
  if (!item.token)
    return `<p class="muted small">${ico('lock', 'ico-s')} Made with an older version: its results delete themselves on ${escapeHTML(until)}.</p>`;
  return `<details class="key-box">
    <summary>${ico('lock', 'ico-s')} This browser manages this homework. <span class="muted small">What does that mean?</span></summary>
    <p>When you assigned it, this browser got a secret teacher key, automatically. You never type it and students never see it. It is what lets you see each student's answers${item.lock ? ', reset a student’s phone' : ''}, stop the homework early and delete the results, and what stops a student from deleting everyone's results.</p>
    <p><strong>Using a second computer?</strong> Send your homework there first. <strong>Lost it?</strong> Nothing breaks: students can still hand in, and the results delete themselves on ${escapeHTML(until)}.</p>
    <div class="actions"><button class="small-button" type="button" id="hwKeyMove">Send to another device</button><button class="small-button" type="button" id="hwKeyBackup">Download a backup file</button></div>
  </details>`;
}

function renderHomeworkTeacher() {
  const stage = $('#homeworkStage');
  const list = hwGet(HW_KEY, []);
  if (!list.length) {
    state.hw = null;
    stage.innerHTML =
      hwMineHTML() +
      '<div class="panel"><h1>Homework</h1><div class="actions" style="margin-bottom:8px"><button class="button" id="hwClassesBtn" type="button">Classes and student codes</button></div><p>No homework yet. Write a quiz in <strong>Make a quiz</strong>, tap <strong>Advanced</strong> (gear icon), pick a due date and press <strong>Assign as homework</strong>.</p><p class="muted">Students open the link and play on their own device. Their nicknames, points and per-question results appear live, and are kept until 7 days after the due date.</p></div>';
    stage.onclick = event => {
      if (event.target.closest('#hwClassesBtn')) setView('classes');
    };
    return;
  }

  // Homework assigned while the server was unreachable is connected the next time the teacher is online.
  list
    .filter(item => item.token && !item.reg && Date.now() < item.due)
    .forEach(item => {
      hwRegister(item);
    });
  const selected = state.hw?.selected ? list.find(item => item.id === state.hw.selected) : null;
  if (!selected) {
    state.hw = null;
    const cards = list
      .map(item => {
        const closed = Date.now() > item.due || Boolean(item.stopped);
        const tone =
          [...String(item.id)].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) >>> 0, 7) % QUIZ_ICONS.length;
        const id = escapeHTML(item.id);
        const { kind, chips } = hwCardMeta(item, tone);
        const chipHtml = [
          ...chips,
          ...(item.practice ? ['Unlimited practice'] : []),
          ...(item.graded ? ['Graded by server'] : []),
          ...(item.className ? [item.className] : []),
        ]
          .map(c => `<span class="quiz-chip">${escapeHTML(c)}</span>`)
          .join('');
        const createdLabel = item.created ? DATE_TIME_FMT.format(new Date(item.created)) : '';
        return `<article class="quiz-card tone-${tone}">
        <div class="quiz-cover"><span class="quiz-kind">${escapeHTML(kind.label)}</span></div>
        <div class="quiz-body">
          <h3 title="${escapeHTML(item.title)}">${escapeHTML(item.title)}</h3>
          <p>${closed ? `Closed ${escapeHTML(hwWhen(item.due))}` : `${item.opens && Date.now() < item.opens ? `Opens ${escapeHTML(hwWhen(item.opens))} · ` : ''}Due ${escapeHTML(hwWhen(item.due))}`}</p>${
            closed
              ? (() => {
                  const left = Math.max(0, Math.ceil((item.due + 7 * 86400e3 - Date.now()) / 86400e3));
                  return `<p class="hw-keep${left <= 3 ? ' is-soon' : ''}">Results are deleted ${left === 0 ? 'today' : left === 1 ? 'tomorrow' : `in ${left} days`}. Download the CSV to keep them.</p>`;
                })()
              : ''
          }
          <div class="quiz-meta"><span>${item.count} question${item.count === 1 ? '' : 's'}</span>${chipHtml}${createdLabel ? `<span class="quiz-date">${escapeHTML(createdLabel)}</span>` : ''}</div>
          <div class="quiz-actions"><button class="qa-primary" data-hw-open="${id}">Details</button><button data-hw-copy="${id}" aria-label="Copy student link" title="Copy student link">${ico('copy', 'ico-s')}</button></div>
        </div>
      </article>`;
      })
      .join('');
    stage.innerHTML = `${hwMineHTML()}<div class="head-row"><div><h1>Homework</h1><p class="lead">Tap <strong>Details</strong> on any assignment to view its live leaderboard and link.</p></div><span class="muted small">${list.length} assignment${list.length === 1 ? '' : 's'} <button class="small-button" id="hwClassesBtn" type="button">Classes and student codes</button></span></div><div class="quiz-grid">${cards}</div>`;
    stage.onclick = event => {
      if (event.target.closest('#hwClassesBtn')) {
        setView('classes');
        return;
      }
      const open = event.target.closest('[data-hw-open]');
      if (open) {
        state.hw = { selected: open.dataset.hwOpen };
        renderHomeworkTeacher();
        return;
      }
      const copy = event.target.closest('[data-hw-copy]');
      if (copy) {
        const item = list.find(entry => entry.id === copy.dataset.hwCopy);
        if (item)
          navigator.clipboard
            ?.writeText(item.link)
            .then(() => toast('Link copied.', 'success'))
            .catch(() => toast('Open Details to copy the link.'));
      }
    };
    return;
  }

  const closed = Date.now() > selected.due || Boolean(selected.stopped);
  const { kind, chips } = hwCardMeta(selected);
  const summary = [
    kind.label,
    `${selected.count} question${selected.count === 1 ? '' : 's'}`,
    ...chips,
    ...(selected.practice ? ['Unlimited practice (leaderboard keeps best score)'] : []),
    ...(selected.graded ? ['Graded by the server (answers are not in the student link)'] : []),
    ...(selected.className ? [`Class: ${selected.className}`] : []),
    closed ? `Stopped / closed on ${hwWhen(selected.due)}` : `Open until ${hwWhen(selected.due)}`,
  ].join(' · ');
  stage.innerHTML = `<p style="margin:0 0 16px"><button class="back-button" id="hwAllBack" type="button">← All homework</button></p>
  <div class="panel"><h1>${escapeHTML(selected.title)}</h1><p>${escapeHTML(summary)}</p>
    <label class="field" for="hwLink">Link for students</label><input id="hwLink" readonly style="width:100%" value="${escapeHTML(selected.link)}">
    <div class="actions" style="margin-top:12px">
      <button class="button button-primary" id="hwCopyLink" type="button" aria-label="Copy link" title="Copy link">${ico('copy', 'ico-s')}</button>
      ${closed ? '' : '<button class="button" id="hwStop" type="button">Stop homework</button>'}
      <button class="button" id="hwAgain" type="button">Give it again with new dates</button>
    </div>
    <ul class="hw-facts">
      <li>${selected.graded ? '<strong>Marked automatically.</strong> The right answers are not in the student link; students see them after the due date.' : selected.roster || selected.lock ? '<strong>Scores come from the students’ own phones.</strong> For marks nobody can fake, assign it with “Check answers on the server”.' : '<strong>Everyday homework.</strong> Students type any name and play. Need marks you can trust? Open “Anti-cheat” when you assign it.'}</li>
      ${selected.roster ? `<li><strong>Class: ${escapeHTML(selected.className || '')}.</strong> Students pick their name and type their personal code.</li>` : ''}
      ${selected.lock ? '<li><strong>One phone per student.</strong> If something looks odd, it shows under “Phone check” below.</li>' : ''}
    </ul>
    ${hwKeyBoxHTML(selected)}</div>
  <div class="panel" style="margin-top:16px"><h2>Results &amp; leaderboard</h2>
    <div id="hwBoard"></div>
    <label class="check-row" style="margin-top:12px"><input type="checkbox" id="hwKeepDetails" checked><span>When I delete this homework, keep the results until they expire on their own (untick to erase them now)</span></label>
    <div class="actions" style="margin-top:12px"><button class="button button-danger-soft" id="hwDelete" type="button">Delete homework</button></div></div>`;
  let prompts = [];
  try {
    prompts = (parseMarkdownQuiz(selected.md).questions || []).map(q => q.prompt);
  } catch {
    /* the board still works without prompts */
  }
  if (selected.token && !selected.reg) hwRegister(selected);
  boardWatch($('#hwBoard'), `/api/hw/${selected.id}`, null, 'No one has finished yet.', {
    headers: hwTeacherHeaders(selected),
    names: hwRosterNames(selected),
    cacheId: selected.classId ? selected.id : '',
    teacher: {
      title: selected.title,
      prompts,
      roster: selected.roster || null,
      resetUrl: selected.lock ? `/api/hw/${selected.id}` : '',
      markUrl: `/api/hw/${selected.id}`,
    },
  });
  stage.onclick = event => {
    const id = event.target.closest('button')?.id;
    if (id === 'hwAllBack') {
      state.hw = null;
      renderHomeworkTeacher();
    } else if (id === 'hwAgain') homeworkAgain(selected);
    else if (id === 'hwKeyMove')
      ensureBackup()
        .then(() => {
          setView('settings');
          return sendToDevice();
        })
        .catch(error => toast(error.message, 'error'));
    else if (id === 'hwKeyBackup')
      ensureBackup()
        .then(() => exportLibraryBackup())
        .catch(error => toast(error.message, 'error'));
    else if (id === 'hwCopyLink')
      navigator.clipboard
        ?.writeText(selected.link)
        .then(() => toast('Link copied.', 'success'))
        .catch(() => {
          $('#hwLink').select();
          toast('Select the link and copy it.');
        });
    else if (id === 'hwStop') {
      if (
        !window.confirm(
          `Stop "${selected.title}" now? No new students will be able to open the link, while your results stay stored.`
        )
      )
        return;
      if (selected.share)
        fetch(`${getApiBase()}/api/share/${selected.share.id}`, {
          method: 'DELETE',
          headers: { 'x-delete-token': selected.share.token },
        }).catch(() => {});
      // The server also stops taking results, so a student who still has the quiz open cannot add one later.
      if (selected.token)
        fetch(`${getApiBase()}/api/hw/${selected.id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', ...hwTeacherHeaders(selected) },
          body: JSON.stringify({ stop: 1 }),
        }).catch(() => {});
      const updated = hwGet(HW_KEY, []).map(item =>
        item.id === selected.id ? { ...item, due: Math.min(item.due, Date.now()), stopped: true } : item
      );
      hwSet(HW_KEY, updated);
      toast('Homework stopped. Results are still stored.', 'success');
      renderHomeworkTeacher();
    } else if (id === 'hwDelete') {
      const keepDetails = Boolean($('#hwKeepDetails')?.checked);
      const msg = keepDetails
        ? `Delete "${selected.title}" from your list? The student link stops working, while the results stay stored until 7 days after the due date.`
        : `Delete "${selected.title}" AND permanently wipe its leaderboard details from the server?`;
      if (!window.confirm(msg)) return;
      if (selected.share)
        fetch(`${getApiBase()}/api/share/${selected.share.id}`, {
          method: 'DELETE',
          headers: { 'x-delete-token': selected.share.token },
        }).catch(() => {});
      if (!keepDetails && selected.token)
        fetch(`${getApiBase()}/api/hw/${selected.id}`, { method: 'DELETE', headers: hwTeacherHeaders(selected) }).catch(
          () => {}
        );
      hwSet(
        HW_KEY,
        hwGet(HW_KEY, []).filter(item => item.id !== selected.id)
      );
      state.hw = null;
      toast(
        keepDetails ? 'Homework removed. Leaderboard details kept.' : 'Homework and leaderboard details deleted.',
        'success'
      );
      renderHomeworkTeacher();
    }
  };
}

/* ---------- Class lists (teacher) ----------
   A class is a list of names kept in the teacher's browser (localStorage `skimquiz-classes`, carried by backups and "Send to another
   device"). Each student gets a fixed 6-character code to hand out once. Homework assigned to a class:
   - puts the names (not the codes) inside the encrypted student copy, so students pick their name from a list;
   - sends the server only {studentId: PBKDF2(CODE, "skimquiz-code:homeworkId:studentId")} (see studentCodeKey); the server keeps an
     HMAC of that keyed with its DATA_KEY secret. It never sees a name or a code, yet it refuses a result unless the student knows
     their own code, and keeps one result per student. The student's browser does the same PBKDF2 run and sends only its result.
   The teacher's view shows who has not handed in yet. */
const CLASSES_KEY = 'skimquiz-classes';

/* ---------- Gradebook ----------
   One table per class: every student × every homework assigned to that class from this browser, with points and % right. The
   server deletes results 7 days after the due date, so each result list the teacher sees is also kept here (localStorage
   `skimquiz-hw-results-ID`, only student ids, points and right/wrong marks); the gradebook uses the server's copy while it exists
   and this one after. Names come from the class list in this browser, as everywhere else. */
const hwResultsKey = id => `skimquiz-hw-results-${id}`;
function hwCacheResults(id, data) {
  if (!Array.isArray(data?.rows)) return;
  hwSet(hwResultsKey(id), {
    at: Date.now(),
    rows: data.rows
      .filter(row => row.sid)
      .map(row => ({ sid: row.sid, s: row.s, ...(typeof row.r === 'string' ? { r: row.r } : {}), t: row.t })),
  });
}
async function gradebookColumns(klass) {
  const items = hwGet(HW_KEY, [])
    .filter(item => item.classId === klass.id)
    .sort((a, b) => (a.due || 0) - (b.due || 0));
  return Promise.all(
    items.map(async item => {
      let rows = null;
      if (item.token) {
        try {
          const response = await fetch(new URL(`/api/hw/${item.id}`, getApiBase()), {
            cache: 'no-store',
            headers: hwTeacherHeaders(item),
          });
          if (response.ok) {
            const data = await response.json();
            hwCacheResults(item.id, data);
            rows = data.rows.filter(row => row.sid);
          }
        } catch {
          /* offline: the copy kept here is used */
        }
      }
      if (!rows) rows = hwGet(hwResultsKey(item.id), null)?.rows || null;
      return { item, rows };
    })
  );
}
const gradebookPct = row => {
  if (typeof row?.r !== 'string') return null;
  const asked = [...row.r].filter(c => c === '0' || c === '1').length;
  return asked ? Math.round((100 * [...row.r].filter(c => c === '1').length) / asked) : null;
};
async function renderGradebook(klass, mount) {
  mount.innerHTML = '<p class="muted">Loading the results…</p>';
  const cols = await gradebookColumns(klass);
  if (!cols.length) {
    mount.innerHTML = '<p class="muted">No homework has been assigned to this class from this browser yet.</p>';
    return;
  }
  const now = Date.now();
  const cell = (col, sid) => {
    if (!col.rows) return { text: '?', title: 'Results deleted before they were kept here' };
    const row = col.rows.find(r => r.sid === sid);
    if (!row) return { text: now > col.item.due ? 'missed' : '—', missed: now > col.item.due };
    const pct = gradebookPct(row);
    return { text: `${Number(row.s).toLocaleString()}${pct == null ? '' : ` · ${pct}%`}`, pct, s: row.s };
  };
  const average = sid => {
    const list = cols
      .map(col => cell(col, sid))
      .filter(c => c.pct != null || c.missed)
      .map(c => (c.missed ? 0 : c.pct));
    return list.length ? Math.round(list.reduce((a, b) => a + b, 0) / list.length) : null;
  };
  mount.innerHTML = `<div class="gradebook-wrap"><table class="class-table gradebook"><thead><tr><th>Student</th>${cols.map(col => `<th title="${escapeHTML(col.item.title)}">${escapeHTML(String(col.item.title).slice(0, 28))}<span class="muted small">${escapeHTML(hwWhen(col.item.due))}</span></th>`).join('')}<th>Average</th></tr></thead>
    <tbody>${klass.students
      .map(
        s =>
          `<tr><th scope="row">${escapeHTML(s.name)}</th>${cols
            .map(col => {
              const c = cell(col, s.id);
              return `<td class="${c.missed ? 'gb-missed' : c.pct != null && c.pct < 50 ? 'gb-low' : ''}"${c.title ? ` title="${escapeHTML(c.title)}"` : ''}>${escapeHTML(c.text)}</td>`;
            })
            .join('')}<td><strong>${average(s.id) == null ? '—' : `${average(s.id)}%`}</strong></td></tr>`
      )
      .join('')}</tbody></table></div>
    <p class="muted small">Points · % right. "Missed" counts as 0% in the average once the due date has passed. Results are kept in this browser after the server deletes them, so open this page now and then.</p>
    <div class="actions"><button class="button" type="button" id="gbXlsx">Download gradebook (Excel)</button><button class="button" type="button" id="gbCsv">CSV</button></div>`;
  const table = format =>
    downloadTable(
      `${klass.name.replace(/[^0-9A-Za-z\u00C0-\uFFFF]+/g, '-').slice(0, 40) || 'class'}-gradebook.csv`,
      [
        [
          'Student',
          ...cols.flatMap(col => [`${col.item.title} (points)`, `${col.item.title} (% right)`]),
          'Average % right',
        ],
        ...klass.students.map(s => [
          s.name,
          ...cols.flatMap(col => {
            const c = cell(col, s.id);
            return c.s != null ? [c.s, c.pct ?? ''] : [c.text, ''];
          }),
          average(s.id) ?? '',
        ]),
      ],
      format
    );
  $('#gbXlsx', mount).addEventListener('click', () => table('xlsx'));
  $('#gbCsv', mount).addEventListener('click', () => table('csv'));
}
// 100,000 rounds: about a tenth of a second on a phone, so a stolen copy of the server data costs an attacker the same per guess.
const CODE_ITERATIONS = 100000;
async function studentCodeKey(hwId, sid, code) {
  const text = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', text.encode(String(code).toUpperCase()), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: text.encode(`skimquiz-code:${hwId}:${sid}`), iterations: CODE_ITERATIONS },
    base,
    256
  );
  return Array.from(new Uint8Array(bits), b => b.toString(16).padStart(2, '0')).join('');
}
const STUDENT_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // no 0/O, 1/I/L
const randomFrom = (alphabet, length) =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)), b => alphabet[b % alphabet.length]).join('');
const classesGet = () => {
  const list = hwGet(CLASSES_KEY, []);
  return Array.isArray(list) ? list.filter(c => c && Array.isArray(c.students)) : [];
};
const classesSet = list => hwSet(CLASSES_KEY, list.slice(0, 50));
const cleanStudentName = name =>
  String(name || '')
    .replace(/[<>\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);

// Keeps each existing student's id and code when the list is edited; new names get new ones.
function rosterFromText(text, old = []) {
  const seen = new Set();
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const name = cleanStudentName(line);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const before = old.find(s => s.name.toLowerCase() === name.toLowerCase());
    out.push(
      before
        ? { ...before, name }
        : { id: randomFrom('abcdefghijkmnpqrstuvwxyz23456789', 6), name, code: randomFrom(STUDENT_CODE_ALPHABET, 6) }
    );
    if (out.length >= 200) break;
  }
  return out;
}

// The Classes tab (view "classes"). Its own page since this version; Homework and Settings link to it.
function renderClasses() {
  const stage = $('#classesStage');
  if (!stage) return;
  const list = classesGet();
  const open = state.classOpen ? list.find(c => c.id === state.classOpen) : null;
  if (open) {
    stage.innerHTML = `<p style="margin:0 0 16px"><button class="back-button" id="clsBack" type="button">← All classes</button></p>
    <div class="panel"><h1>${escapeHTML(open.name)}</h1><p class="muted">${open.students.length} student${open.students.length === 1 ? '' : 's'}. Give each student their code once (print the slips, or read them out). The codes stay the same for every homework you assign to this class.</p>
      <div class="actions"><button class="button button-primary" id="clsPrint" type="button">Print code slips</button><button class="button" id="clsXlsx" type="button">Download codes (Excel)</button><button class="button" id="clsCsv" type="button">CSV</button></div>
      <table class="class-table"><thead><tr><th>Name</th><th>Code</th><th>Extra time</th></tr></thead><tbody>${open.students.map(s => `<tr><td><input class="cls-name" data-rename="${escapeHTML(s.id)}" value="${escapeHTML(s.name)}" maxlength="40" aria-label="Name" data-no-i18n></td><td><code>${escapeHTML(s.code)}</code></td><td><select data-extra="${escapeHTML(s.id)}" aria-label="Extra time for ${escapeHTML(s.name)}"><option value="0">None</option><option value="50"${s.extra === 50 ? ' selected' : ''}>50% more</option><option value="100"${s.extra === 100 ? ' selected' : ''}>Twice as long</option></select></td></tr>`).join('')}</tbody></table>
      <p class="muted small">Extra time applies to homework you assign to this class from now on (each question's timer and the exam time limit).</p>
      <h2 style="margin-top:20px">Gradebook</h2>
      <div id="clsGradebook"><button class="button" id="clsGradebookOpen" type="button">Show every homework result</button></div>
      <p class="muted small">To fix or change a name, edit it in the table: the student keeps their code and results. Homework links already sent still show the old name in the list, which is fine: it is the same student.</p>
      <label class="field" for="clsNames">Add or remove students (one name per line). Students who stay keep their code.</label>
      <textarea id="clsNames" rows="8" style="width:100%" data-no-i18n>${escapeHTML(open.students.map(s => s.name).join('\n'))}</textarea>
      <div class="actions" style="margin-top:12px"><button class="button" id="clsSave" type="button">Save names</button><button class="button button-danger-soft" id="clsDelete" type="button">Delete class</button></div>
    </div>
    <div class="print-slips" aria-hidden="true">${open.students.map(s => `<div class="slip"><strong>${escapeHTML(s.name)}</strong><span>${escapeHTML(open.name)}</span><code>${escapeHTML(s.code)}</code><small>Your homework code. Keep it private.</small></div>`).join('')}</div>`;
    stage.onchange = event => {
      const renamed = event.target.closest('[data-rename]');
      if (renamed) {
        // A rename keeps the student's id and code, so earlier results, the gradebook and their code slip stay theirs.
        const name = cleanStudentName(renamed.value);
        const clash = open.students.some(
          s => s.id !== renamed.dataset.rename && s.name.toLowerCase() === name.toLowerCase()
        );
        if (!name || clash) {
          toast(name ? 'Another student already has that name.' : 'Type a name.', 'error');
          renamed.value = open.students.find(s => s.id === renamed.dataset.rename)?.name || '';
          return;
        }
        classesSet(
          classesGet().map(c =>
            c.id === open.id
              ? { ...c, students: c.students.map(s => (s.id === renamed.dataset.rename ? { ...s, name } : s)) }
              : c
          )
        );
        toast('Name changed. Their code stays the same.', 'success');
        renderClasses();
        return;
      }
      const box = event.target.closest('[data-extra]');
      if (!box) return;
      const extra = Number(box.value);
      classesSet(
        classesGet().map(c =>
          c.id === open.id
            ? {
                ...c,
                students: c.students.map(s => (s.id === box.dataset.extra ? { ...s, extra: extra || undefined } : s)),
              }
            : c
        )
      );
      toast(extra ? 'Extra time saved for this student.' : 'Extra time removed.', 'success');
    };
    stage.onclick = event => {
      const id = event.target.closest('button')?.id;
      if (id === 'clsBack') {
        state.classOpen = null;
        renderClasses();
      } else if (id === 'clsGradebookOpen') renderGradebook(open, $('#clsGradebook'));
      else if (id === 'clsPrint') window.print();
      else if (id === 'clsCsv' || id === 'clsXlsx')
        downloadTable(
          `${open.name.replace(/[^0-9A-Za-z\u00C0-\uFFFF]+/g, '-').slice(0, 40) || 'class'}-codes.csv`,
          [['Name', 'Code', 'Extra time'], ...open.students.map(s => [s.name, s.code, s.extra ? `+${s.extra}%` : ''])],
          id === 'clsXlsx' ? 'xlsx' : 'csv'
        );
      else if (id === 'clsSave') {
        const students = rosterFromText($('#clsNames').value, open.students);
        if (!students.length) return toast('Add at least one name.', 'error');
        classesSet(classesGet().map(c => (c.id === open.id ? { ...c, students } : c)));
        toast('Class saved. New students got new codes.', 'success');
        renderClasses();
      } else if (id === 'clsDelete') {
        if (!window.confirm(`Delete the class "${open.name}"? Homework already assigned keeps working.`)) return;
        classesSet(classesGet().filter(c => c.id !== open.id));
        state.classOpen = null;
        renderClasses();
      }
    };
    return;
  }
  stage.innerHTML = `<div class="panel"><h1>Classes</h1><p class="muted">Optional. With a class, students pick their name and type a personal code in homework and live games, so you know who did what, nobody can pretend to be someone else, and you see who hasn't handed in yet. The names stay on this computer; the server never sees them.</p>
    ${list.length ? `<div class="player-list">${list.map(c => `<div class="player-row"><span>${escapeHTML(c.name)} <span class="muted small">· ${c.students.length} students</span></span><button class="small-button" data-cls-open="${escapeHTML(c.id)}">Open</button></div>`).join('')}</div>` : ''}
    <h2 style="margin-top:20px">New class</h2>
    <label class="field" for="clsNewName">Class name</label><input id="clsNewName" maxlength="40" style="width:100%" placeholder="e.g. 9B Physics">
    <label class="field" for="clsNewNames">Student names, one per line</label><textarea id="clsNewNames" rows="8" style="width:100%" placeholder="Alex Petrov&#10;Mia Ivanova" data-no-i18n></textarea>
    <div class="actions" style="margin-top:12px"><button class="button button-primary" id="clsCreate" type="button">Create class and codes</button></div>
  </div>`;
  stage.onclick = event => {
    const openBtn = event.target.closest('[data-cls-open]');
    if (openBtn) {
      state.classOpen = openBtn.dataset.clsOpen;
      renderClasses();
      return;
    }
    const id = event.target.closest('button')?.id;
    if (id === 'clsCreate') {
      const name = cleanStudentName($('#clsNewName').value);
      const students = rosterFromText($('#clsNewNames').value);
      if (!name) return toast('Give the class a name.', 'error');
      if (!students.length) return toast('Add at least one student name.', 'error');
      const item = { id: randomFrom('abcdefghijkmnpqrstuvwxyz23456789', 8), name, students, created: Date.now() };
      classesSet([item, ...classesGet()]);
      state.classOpen = item.id;
      renderClasses();
      toast('Class created. Print the code slips and hand them out.', 'success');
    }
  };
}

/* ---------- Graded homework: the student copy has no answers; the server marks ----------
   hwGradedParts turns the quiz into (1) a student copy whose questions keep their text, options and pictures but whose marks are
   placeholders (the first option, or the first two of a select-all question, so the question type still shows) and whose typed answers
   and explanations are gone; frontmatter gets `reveal_answers: end` so nothing is marked while playing; (2) the answer key for the
   server (see cleanAnswerKey in src/worker.js). The copy is checked by parsing it back before anything is uploaded. */
const HW_HIDDEN_TYPED = 'answer-kept-by-server';
function hwGradedParts(raw, parsed) {
  const source = looksMarkdown(raw) ? raw : plainToMarkdown(raw);
  const fm = source.match(/^(﻿?---[ \t]*\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/);
  const headLines = fm ? fm[2].split(/\r?\n/) : [];
  const keptHead = headLines.filter(
    line => !/^\s*(design|exam_[a-z_]+|reveal_answers|reveal|points|penalty)\s*:/i.test(line)
  );
  keptHead.push('reveal_answers: end');
  const body = fm ? source.slice(fm[0].length) : source;
  const out = [];
  let block = null; // lines of the current question
  let qn = -1; // index of the current question
  const shuffled = {}; // question index -> student-copy order of its items (order) or right-hand answers (match)
  const kindOf = lines => {
    const line = lines.find(l => /^\s*>\s*Type:/i.test(l));
    return line ? qkKindName(line.replace(/^\s*>\s*Type:/i, '')) : '';
  };
  const flush = () => {
    if (!block) return;
    const kind = kindOf(block);
    if (kind) {
      // Other question types: everything that gives the answer away is hidden or shuffled; the server keeps the key.
      const itemRe = /^(\s*[-*]\s+)(?:\[[ xX]\]\s+)?(.+?)\s*$/;
      const itemLines = block.filter(l => itemRe.test(l));
      const perm = qkShuffle(itemLines.length);
      if (kind === 'order' || kind === 'match') shuffled[qn] = perm;
      let itemNo = 0;
      let eqDone = false;
      const groupsLine = block.some(l => /^\s*>\s*Groups:/i.test(l));
      for (const line of block) {
        if (/^\s*>\s*Explanation:/i.test(line)) continue;
        if (/^\s*=\s*\S/.test(line)) {
          if (kind === 'blanks') out.push(`= ${QK_HIDDEN}`);
          else if (kind === 'hotspot' && !eqDone) {
            out.push(`= ${QK_HIDDEN}`);
            eqDone = true;
          }
          continue; // open: the model answer stays with the teacher
        }
        const item = line.match(itemRe);
        if (item && (kind === 'order' || kind === 'match' || kind === 'groups')) {
          if (kind === 'order') out.push(`${item[1]}${itemLines[perm[itemNo]].match(itemRe)[2]}`);
          else if (kind === 'match') {
            const left = item[2].split('=')[0].trim();
            const right = itemLines[perm[itemNo]].match(itemRe)[2].split('=').slice(1).join('=').trim();
            out.push(`${item[1]}${left} = ${right}`);
          } else out.push(`${item[1]}${item[2].split('=')[0].trim()} = ?`);
          itemNo += 1;
          continue;
        }
        if (kind === 'groups' && !groupsLine && /^\s*>\s*Type:/i.test(line)) {
          out.push(line);
          out.push(`> Groups: ${parsed.questions[qn]?.groups?.join(' | ') || ''}`);
          continue;
        }
        out.push(line);
      }
      block = null;
      return;
    }
    const marks = block.filter(line => /^\s*[-*]\s+\[[xX]\]\s+/.test(line)).length;
    let toMark = marks > 1 ? 2 : 1;
    let typedDone = false;
    for (const line of block) {
      if (/^\s*>\s*Explanation:/i.test(line)) continue;
      if (/^\s*=\s*\S/.test(line)) {
        if (!typedDone) {
          out.push(`= ${HW_HIDDEN_TYPED}`);
          typedDone = true;
        }
        continue;
      }
      const option = line.match(/^(\s*[-*]\s+)\[[ xX]\](\s+.*)$/);
      if (option) {
        out.push(`${option[1]}[${toMark > 0 ? 'x' : ' '}]${option[2]}`);
        toMark -= 1;
        continue;
      }
      out.push(line);
    }
    block = null;
  };
  for (const line of body.split(/\r?\n/)) {
    if (/^##\s+/.test(line)) {
      flush();
      qn += 1;
      out.push(line);
      block = [];
      continue;
    }
    if (block) block.push(line);
    else out.push(line);
  }
  flush();
  const studentMd = `---\n${keptHead.join('\n')}\n---\n${out.join('\n')}`;
  const check = parseMarkdownQuiz(studentMd);
  const same =
    check.questions.length === parsed.questions.length &&
    check.questions.every(
      (q, i) =>
        isText(q) === isText(parsed.questions[i]) &&
        (q.kind || '') === (parsed.questions[i].kind || '') &&
        (isSpecial(q) || JSON.stringify(q.options) === JSON.stringify(parsed.questions[i].options)) &&
        q.prompt === parsed.questions[i].prompt
    );
  if (!same)
    throw new Error(
      'This quiz could not be turned into a graded copy. Check that every question has a heading and options.'
    );
  const key = {
    q: parsed.questions.map((q, i) => hwKeyItem(q, shuffled[i])),
    e: parsed.questions.map(q => String(q.explanation || '').slice(0, 600)),
    pts: { ...(parsed.game?.pts || POINTS_DEFAULT) },
    pick: Number(parsed.pickQuestions) > 0,
  };
  return { studentMd, key };
}

// A graded answer of another type, for the review list: what the student gave and the right answer, as text.
// mine is in student-copy positions, so it is read against the student copy in its own order (no shuffling).
function hwSpecialReview(q, mine, mark, right) {
  const asIs = qkPrepare(
    q,
    false,
    Array.from({ length: (q.kind === 'match' ? q.rights : q.options || []).length }, (_, i) => i)
  );
  return {
    kind: q.kind,
    mine: mine == null || mine === '-' ? '' : qkChoiceText(asIs, mine),
    right,
    ok: mark === '1',
    pending: mark === '?',
    unscored: !isScored(q) && q.kind !== 'open',
  };
}

// One question of the server's answer key. perm: the student copy's order of an order/match question (student position -> file position).
function hwKeyItem(q, perm) {
  if (isText(q)) return { t: 't', a: q.accepted.map(normText), d: q.accepted };
  if (!isSpecial(q)) return { t: 'c', c: correctOf(q), n: q.options.length };
  const d = answerText(q);
  if (q.kind === 'order') return { t: 'o', c: q.options.map((_, k) => perm.indexOf(k)), d }; // the right sequence, in student-copy positions
  if (q.kind === 'match') return { t: 'm', c: q.lefts.map((_, i) => perm.indexOf(i)), n: q.rights.length, d };
  if (q.kind === 'groups') return { t: 'g', c: [...q.groupOf], n: q.groups.length, d };
  if (q.kind === 'blanks') return { t: 'b', d: q.blanks };
  if (q.kind === 'hotspot') return { t: 'h', s: q.spots, d };
  return { t: 'u', open: q.kind === 'open', d };
}

// The student's answers in the quiz file's own order (questions and options may have been shuffled on screen).
function hwGradedAnswers(run, md) {
  const base = parseMarkdownQuiz(md).questions;
  const answers = base.map(() => (Number(run.quiz?.pickQuestions) > 0 ? '-' : null));
  run.questions.forEach((q, i) => {
    const at = Number.isInteger(q.orig) ? q.orig : i;
    const choice = run.log[i];
    if (at >= answers.length) return;
    if (choice == null || choice === '') {
      answers[at] = null;
      return;
    }
    if (isText(q)) {
      answers[at] = String(choice).slice(0, 160);
      return;
    }
    if (isSpecial(q)) {
      // Back to student-copy positions (the play copy shuffled them again: perm is screen position -> student-copy position).
      const c = qkClean(q, choice);
      if (c === null) {
        answers[at] = null;
        return;
      }
      if (q.kind === 'order') answers[at] = c.map(d => q.perm[d]);
      else if (q.kind === 'match') answers[at] = c.map(d => q.perm[d]);
      else if (q.kind === 'groups') {
        const out = [];
        c.forEach((g, d) => {
          out[q.perm[d]] = g;
        });
        answers[at] = out;
      } else if (q.kind === 'poll')
        answers[at] = q.perm[c]; // kept so the student sees their vote; the server gives it no points
      else answers[at] = c;
      return;
    }
    const picks = choiceList(choice)
      .map(index => base[at].options.indexOf(q.options[index]))
      .filter(index => index >= 0)
      .sort((a, b) => a - b);
    answers[at] = picks.length ? (base[at].multi ? picks : picks[0]) : null;
  });
  return answers;
}

async function hwSendGraded(run, keepalive = false) {
  const hw = run.homework;
  const body = JSON.stringify({
    ...(hw.sid
      ? { sid: hw.sid, code: hw.code, ...(await hwLockFields(hw.id, hw.sid, hw.ch)) }
      : { k: hwPid(hw.id), n: hw.name }),
    a: hwGradedAnswers(run, state.hwOpen?.md || hw.md),
    ...(hw.key ? { p: await hwProof(hw.key) } : {}),
  });
  const response = await fetch(new URL(`/api/hw/${hw.id}`, getApiBase()), {
    method: 'POST',
    keepalive,
    headers: { 'content-type': 'application/json' },
    body,
  });
  const reply = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Object.assign(new Error(reply.error || `The server refused the answers (${response.status}).`), {
      status: response.status,
      reply,
    });
  return reply.result;
}

// A row of another question type in the hand-in summary (no right answers before the due date).
function hwSpecialRowHTML(item, i) {
  const state = item.pending ? 'Waiting for your teacher' : item.unscored ? 'Saved' : item.ok ? 'Right' : 'Not right';
  const mark = item.pending || item.unscored ? '' : ico(item.ok ? 'check' : 'x', 'ico-s');
  return `<li class="end-review-row ${item.pending || item.unscored ? '' : item.ok ? 'is-ok' : 'is-bad'}"><div class="end-review-top"><span class="end-review-num">${i + 1}</span><strong class="end-review-q">${richText(item.prompt)}</strong><span class="end-review-mark">${mark} ${state}</span></div><div class="end-review-line">Your answer: <strong>${item.mine ? richText(item.mine) : 'No answer'}</strong></div></li>`;
}

function hwGradedResultHTML(hw, entry) {
  const res = entry.result;
  const due = hwWhen(hw.due);
  const rows = (entry.items || [])
    .map((item, i) =>
      item.kind
        ? hwSpecialRowHTML(item, i)
        : `<li class="end-review-row ${item.ok ? 'is-ok' : 'is-bad'}"><div class="end-review-top"><span class="end-review-num">${i + 1}</span><strong class="end-review-q">${richText(item.prompt)}</strong><span class="end-review-mark">${ico(item.ok ? 'check' : 'x', 'ico-s')} ${item.ok ? 'Right' : item.asked === false ? 'Not in your set' : 'Not right'}</span></div><div class="end-review-line">Your answer: <strong>${item.picked ? escapeHTML(item.picked) : 'No answer'}</strong></div></li>`
    )
    .join('');
  return `<div class="play-card result-hero"><div class="result-score">${res.asked ? Math.round((100 * res.right) / res.asked) : 0}%</div><h2>Handed in</h2>
    <p>Marked by the server: <strong>${res.right} of ${res.asked}</strong> right.</p>
    <div class="result-stats"><div class="result-stat"><strong>${Number(res.s).toLocaleString()}</strong><span>Points</span></div><div class="result-stat"><strong>${res.right}/${res.asked}</strong><span>Right answers</span></div></div>
    ${rows ? `<section class="end-review"><h3>Your answers</h3><ol>${rows}</ol></section>` : ''}
    <p class="muted" id="hwAnswersNote">Right answers and explanations appear after the due date (${escapeHTML(due)}).</p>
    <div class="actions" style="justify-content:center"><button class="button" id="hwShowAnswers" type="button">Show right answers</button>${hw.practice ? '<button class="button button-primary" id="hwAgain" type="button">Practice again</button>' : ''}</div>
    <div id="hwAnswers"></div></div>`;
}

function hwBindGradedResult(hw, entry, mount) {
  $('#hwAgain')?.addEventListener('click', () => {
    state.localRun = null;
    setView('homework');
  });
  $('#hwShowAnswers')?.addEventListener('click', async event => {
    event.target.disabled = true;
    try {
      const response = await fetch(new URL(`/api/hw/${hw.id}?answers=1`, getApiBase()), { cache: 'no-store' });
      const reply = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(
          reply.due
            ? `The right answers are shown after the due date (${hwWhen(reply.due)}).`
            : reply.error || 'The answers are not available yet.'
        );
      const base = parseMarkdownQuiz(hw.md).questions;
      const items = base
        .map((q, i) => {
          const key = reply.answers[i] || {};
          const mine = entry.answers?.[i];
          const asked = mine !== '-';
          if (isSpecial(q))
            return {
              prompt: q.prompt,
              ...hwSpecialReview(
                q,
                mine,
                entry.result?.r?.[i],
                Array.isArray(key.d) ? key.d.map(list => qkRangeText([].concat(list)[0])).join(' · ') : key.d || ''
              ),
              explanation: reply.e?.[i] || '',
              asked,
            };
          return key.t === 't'
            ? {
                prompt: q.prompt,
                accepted: key.d || [],
                picked: typeof mine === 'string' ? mine : '',
                ok: entry.result?.r?.[i] === '1',
                explanation: reply.e?.[i] || '',
                asked,
              }
            : {
                prompt: q.prompt,
                options: q.options,
                correct: key.c || [],
                picked: mine == null || mine === '-' ? null : mine,
                ok: entry.result?.r?.[i] === '1',
                explanation: reply.e?.[i] || '',
                asked,
              };
        })
        .filter(item => item.asked);
      $('#hwAnswers', mount).innerHTML = answerReviewListHTML(items);
      $('#hwAnswersNote', mount)?.remove();
    } catch (error) {
      toast(error.message, 'error');
      event.target.disabled = false;
    }
  });
}

// End of a graded run: send the answers, show what the server says. The local score of a graded run is meaningless (no answer key).
async function homeworkFinishGraded(run, left = false) {
  const hw = run.homework;
  const open = state.hwOpen;
  keepAwake(false);
  const stage = $('#playStage');
  if (!left && stage)
    stage.innerHTML =
      '<div class="play-card result-hero"><h2>Handing in…</h2><p>The server is marking your answers.</p></div>';
  const md = open?.md || hw.md;
  const answers = hwGradedAnswers(run, md);
  try {
    const result = await hwSendGraded(run, left);
    const base = parseMarkdownQuiz(md).questions;
    const items = base.map((q, i) =>
      isSpecial(q)
        ? {
            prompt: q.prompt,
            ...hwSpecialReview(q, answers[i], result.r[i], ''),
            asked: result.r[i] !== '-' || q.kind === 'poll' || q.kind === 'cloud',
          }
        : {
            prompt: q.prompt,
            ok: result.r[i] === '1',
            asked: result.r[i] !== '-',
            picked:
              answers[i] == null || answers[i] === '-'
                ? ''
                : isText(q)
                  ? String(answers[i])
                  : choiceList(answers[i])
                      .map(at => q.options[at])
                      .join(', '),
          }
    );
    const entry = {
      k: hw.sid ? `roster-${hw.sid}` : hwPid(hw.id),
      n: hw.name,
      s: result.s,
      sent: true,
      graded: true,
      result,
      answers,
      items: items.filter(item => item.asked),
      left,
    };
    hwSet(hwDoneKey(hw.id), entry);
    hwProgressClear(hw.id);
    hwOutboxRemove(hw.id);
    try {
      localStorage.removeItem(hwPendingKey(hw.id));
    } catch {
      /* ignore */
    }
    if (left || !stage) return;
    stage.innerHTML =
      hwGradedResultHTML({ ...hw, md }, entry) +
      '<div class="panel" style="margin-top:16px"><div id="hwBoard"></div></div>';
    hwBindGradedResult({ ...hw, md }, entry, stage);
    boardWatch($('#hwBoard'), `/api/hw/${hw.id}`, entry.k, 'The leaderboard is empty.', { names: hwRosterNames(open) });
  } catch (error) {
    const final = error.status === 403 || error.status === 409;
    if (!final) {
      // No connection (or the server is busy): the answers wait on this device and go by themselves when the connection is back.
      hwSet(hwPendingKey(hw.id), {
        k: hw.sid ? `roster-${hw.sid}` : hwPid(hw.id),
        n: hw.name,
        title: hw.title,
        sid: hw.sid || '',
        code: hw.code || '',
        key: hw.key || '',
        ch: hw.ch || '',
        lock: Boolean(open?.lock),
        answers,
      });
      hwOutboxAdd(hw.id);
    } else hwProgressClear(hw.id);
    if (left || !stage) return;
    stage.innerHTML = final
      ? `<div class="play-card result-hero"><h2>Not handed in</h2><p>${escapeHTML(error.message)}</p></div>`
      : `<div class="play-card result-hero"><h2>Saved on this phone</h2><p>There is no connection right now. Your answers are kept here and will be handed in by themselves as soon as the connection is back. You can close this page.</p><div class="actions" style="justify-content:center"><button class="button button-primary" id="hwRetrySend" type="button">Try now</button></div></div>`;
    $('#hwRetrySend')?.addEventListener('click', () => homeworkFinishGraded(run));
  }
}

// Names for a homework's student ids. On the teacher's device the class list as it is now wins, so renaming a student after
// assigning shows the new name everywhere; the names inside the homework link (what students pick from) are a copy made at assignment.
const hwRosterNames = hw => {
  const names = Object.fromEntries((hw?.roster || []).map(s => [s.i, s.n]));
  const klass = hw?.classId ? classesGet().find(c => c.id === hw.classId) : null;
  for (const s of klass?.students || []) if (names[s.id] != null) names[s.id] = s.name;
  return names;
};

/* ---------- Device lock (class homework) ----------
   One ECDSA P-256 key pair per browser, made with extractable = false so the private half can never be copied out, kept in its own
   IndexedDB database. The server keeps the public half per student and gives a fresh single-use challenge each time a run starts; the
   hand-in carries the browser's signature of it. "Forget this device" deletes the key. */
const DEVICE_DB = 'skimquiz-device';
function deviceDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DEVICE_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('keys', { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('This browser cannot store a device key.'));
  });
}
async function deviceKey() {
  const db = await deviceDb();
  const read = () =>
    new Promise(resolve => {
      const req = db.transaction('keys').objectStore('keys').get('main');
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  let entry = await read();
  if (!entry?.priv) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    entry = { id: 'main', priv: pair.privateKey, pub: b64(await crypto.subtle.exportKey('raw', pair.publicKey)) };
    await new Promise((resolve, reject) => {
      const tx = db.transaction('keys', 'readwrite');
      tx.objectStore('keys').put(entry);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }
  db.close();
  return entry;
}
async function deviceSign(text) {
  const { priv } = await deviceKey();
  return b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, new TextEncoder().encode(text)));
}
// Extra fields for a hand-in of locked homework: the run's challenge and this browser's signature of it.
const hwLockFields = async (id, sid, ch) =>
  ch && sid ? { ch, sig: await deviceSign(`skimquiz-hw|${id}|${sid}|${ch}`) } : {};
