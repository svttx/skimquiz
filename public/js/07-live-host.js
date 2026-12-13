/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

async function newKeyText() {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 128 }, true, ['encrypt']);
  return b64(await crypto.subtle.exportKey('raw', key));
}
/* ---------- The teacher's phone as a remote ----------
   The remote link holds the room key and a second secret only the teacher gets. The phone joins the room like a player under a
   reserved name, proves the secret inside the sealed channel, and from then on is never a player: it gets the room's state and
   can press Start, Next, Finish, lock the room, show the code or hide the leaderboard. Anyone without the secret who uses the
   reserved name is simply never let in. */
const REMOTE_NAME = '⚙ Remote';
const hostRemoteLink = host => `${location.origin}/#remote=${host.code}.${host.keyText || ''}.${host.remoteSecret}`;
function hostRemoteState(host) {
  const q = host.lesson ? null : host.quiz.questions?.[host.questionIndex];
  const live = host.status === 'live' || host.status === 'review';
  const waiting = host.players
    .filter(p => !host.answers?.[p.id])
    .map(p => p.name)
    .slice(0, 60);
  return {
    type: 'remote_state',
    title: host.quiz.title,
    code: host.code,
    status: host.status,
    lesson: Boolean(host.lesson),
    paced: Boolean(host.paced),
    index: host.lesson ? (host.slideIndex ?? -1) : host.questionIndex,
    total: host.lesson ? host.quiz.slides.length : host.quiz.questions?.length || 0,
    players: host.players.length,
    answered: host.status === 'live' ? host.players.length - waiting.length : null,
    prompt: live && q ? String(q.prompt).slice(0, 300) : '',
    answer: live && q ? String(answerText(q) || '').slice(0, 300) : '',
    waiting: host.status === 'live' ? waiting : [],
    top: hostStandings(host)
      .slice(0, 5)
      .map(r => ({ n: r.name, s: r.score })),
    locked: Boolean(host.locked),
    lbHidden: Boolean(host.lbHidden),
    showCode: Boolean(host.showCode),
    can: {
      start: Boolean($('#hostStartButton') && !$('#hostStartButton').disabled),
      next: Boolean($('#hostNextButton')),
      finish: Boolean($('#hostFinishButton')),
      nextLabel: $('#hostNextButton')?.textContent || '',
    },
  };
}
function hostRemoteSync(host) {
  if (!host?.remotes?.size) return;
  const body = hostRemoteState(host);
  const sig = JSON.stringify(body);
  if (sig === host.remoteSig) return;
  host.remoteSig = sig;
  host.remotes.forEach(id => hostSend(body, id));
}
function hostRemoteMessage(host, id, data) {
  if (data?.type === 'remote_hello') {
    if (!host.remotePending?.has(id) || typeof data.s !== 'string' || data.s !== host.remoteSecret) return;
    host.remotePending.delete(id);
    (host.remotes ||= new Set()).add(id);
    host.remoteSig = '';
    toast('Your phone is connected as a remote.', 'success');
    scheduleHostRender();
    hostSend(hostRemoteState(host), id);
    return;
  }
  if (data?.type !== 'remote_cmd' || !host.remotes?.has(id)) return;
  const press = sel => {
    const button = $(sel);
    if (button && !button.disabled) button.click();
  };
  if (data.cmd === 'start') press('#hostStartButton');
  else if (data.cmd === 'next') press('#hostNextButton');
  else if (data.cmd === 'finish') press('#hostFinishButton');
  else if (data.cmd === 'lock') hostToggleLock();
  else if (data.cmd === 'code') {
    host.showCode = !host.showCode;
    renderHostPanel();
  } else if (data.cmd === 'lb') {
    host.lbHidden = !host.lbHidden;
    renderHostPanel();
  }
  window.setTimeout(() => {
    if (state.host === host) {
      host.remoteSig = '';
      hostRemoteSync(host);
    }
  }, 150);
}
function hostRemoteBoxHTML(host) {
  if (!host.remoteOpen) return '';
  return `<div class="remote-box panel"><div><strong>Use your phone as a remote</strong><p class="muted small">Scan this with your own phone. It can start the quiz, move to the next question and show who still has to answer. Keep it to yourself: anyone with this code can move the quiz on.</p>${host.remoteQr ? `<div class="qr" role="img" aria-label="QR code for the remote">${host.remoteQr}</div>` : ''}<div class="actions"><button class="small-button" type="button" data-remote-copy>Copy remote link</button><button class="small-button" type="button" data-remote-toggle>Close</button></div></div></div>`;
}
const hostJoinLink = host => `${location.origin}/#join=${host.code}${host.keyText ? `.${host.keyText}` : ''}`;

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const makeCode = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), byte => CODE_ALPHABET[byte % 32]).join('');

// Returns the chosen closing time in ms, or 0 after telling the person why it cannot be used.
function readRoomExpiry() {
  refreshRoomExpiry();
  const time = new Date($('#roomExpires').value).getTime();
  const now = Date.now();
  if (!Number.isFinite(time)) {
    toast('Choose the date and time the live room should close.', 'error');
    return 0;
  }
  if (time < now + ROOM_MIN_MS) {
    toast('The room must stay open for at least 5 minutes.', 'error');
    return 0;
  }
  if (time > now + ROOM_MAX_MS + 60000) {
    toast('A live room can stay open for 3 days at most. Pick an earlier date.', 'error');
    return 0;
  }
  return Math.min(time, now + ROOM_MAX_MS);
}

const hostExpiryNote = host =>
  host.expiresAt
    ? `<p class="room-code-help">Room code valid until ${escapeHTML(DATE_TIME_FMT.format(new Date(host.expiresAt)))}. Keep this page open while players are playing.</p>`
    : '';

const hostBoardNote = host =>
  host.lesson || !host.players?.length
    ? ''
    : '<p class="room-code-help">The leaderboard (nicknames and points only) is kept on the server for 7 days. <button class="small-button" data-board-link>Copy live leaderboard link</button></p>';

// The leaderboard lives on the server: the plain list of nicknames and points goes to the hub whenever it changes.
function hostSyncBoard(host) {
  if (!host.boardDirty || host.lesson || !host.players?.length || host.ws?.readyState !== WebSocket.OPEN) return;
  if (host.revealEnd && host.status !== 'finished') return; // points would give the answers away before the end
  host.boardDirty = false;
  const rows = hostBoard(host)
    .slice(0, 100)
    .map(({ name, score }) => ({ n: name, s: score }));
  const sig = JSON.stringify(rows);
  if (sig === host.boardSig) return;
  host.boardSig = sig;
  host.ws.send(JSON.stringify({ board: rows }));
  boardRemember(host.code, host.quiz.title);
}

async function hostLiveQuiz() {
  const expiresAt = readRoomExpiry();
  if (!expiresAt) return;
  const saved = await saveCurrentQuiz();
  if (!saved) return;
  setView('host');
  keepAwake(true);
  const deck = saved.parsed.type === 'flashcards';
  const lesson = saved.parsed.type === 'lesson' || deck;
  // A lesson (and a flashcard set, shown card by card) is hosted as slides: host.quiz.questions is the list of slides, so the shared
  // picture code (a slide has .image like a question) works unchanged. A passage is a normal quiz room that also sends the passage text.
  const slides = deck
    ? (saved.parsed.shuffleCards ? shuffleArray(saved.parsed.cards) : saved.parsed.cards).map(card => ({
        title: card.front,
        blocks: card.back.split('\n').map(text => ({ k: 'p', text })),
        image: card.image,
        notes: '',
      }))
    : saved.parsed.slides;
  const liveQuiz = lesson
    ? {
        ...saved.parsed,
        slides,
        questions: slides,
        secondsPerQuestion: 0,
        countdownSeconds: 0,
        breakSeconds: 0,
        animation: '',
      }
    : { ...saved.parsed, questions: prepareQuizQuestions(saved.parsed) };
  state.host = {
    lesson,
    deck,
    quiz: liveQuiz,
    expiresAt,
    direct: new Map(),
    token: makeId(),
    players: [],
    status: 'connecting',
    questionIndex: -1,
    answeredCount: 0,
    scores: [],
    qStats: [],
    answers: {},
    tries: 0,
    opened: false,
    images: {},
    imgHave: {},
  };
  Object.assign(state.host, readRoomOptions(lesson));
  state.host.masteryMode = !lesson && Boolean(saved.parsed.masteryMode);
  state.host.redemption = !lesson && Boolean(saved.parsed.redemption);
  if (state.host.masteryMode) state.host.paced = true;
  state.host.rules = lesson ? parseGame({}) : roomGameRules(); // streaks, power-ups and answer feedback (02c-game.js)
  // `reveal_answers: end`: players see nothing right or wrong (and no points) until they finish; streaks and power-ups are off.
  state.host.revealEnd = !lesson && Boolean(saved.parsed.revealEnd);
  state.host.log = {};
  if (state.host.revealEnd) state.host.rules = plainGame(state.host.rules); // no streaks or power-ups, but the teacher's points rule stays
  useQuizAnimation(saved.parsed.animation);
  if (globalThis.crypto?.subtle) {
    try {
      state.host.keyText = await newKeyText();
      state.host.ck = await importKey(state.host.keyText);
      // The hub gets the hash of the join proof, so only players who opened the full link (with the key) can join.
      state.host.joinHash = await sha256Hex(await joinProof(state.host.keyText));
      // A second key, kept only by the teacher, seals the saved copy of the game (hostSaveGame), so players who know the room key
      // still cannot read it, and neither can the server.
      state.host.resumeKey = await newKeyText();
      state.host.remoteSecret = await newKeyText();
      countTeacherUse();
    } catch {
      state.host.keyText = '';
      state.host.ck = null;
      state.host.joinHash = '';
    }
  }
  const host = state.host;
  try {
    host.size = await quizSizeInfo(saved.raw);
  } catch {
    host.size = { tier: 'relay', total: 0, images: 0 };
  }
  if (host.size.tier === 'blocked') {
    toast(quizBlockedMessage(host.size), 'error');
    exitHost();
    return;
  }
  await hostLoadImages(host);
  if (state.host !== host) return;
  const pictures = Object.values(host.images).filter(Boolean);
  if (host.size.tier === 'relay')
    pictures.forEach(item => {
      item.relay = true;
    });
  else if (pictures.length && window.RTCPeerConnection) {
    try {
      host.bundle = await buildQuizBundle(host);
    } catch {
      host.bundle = null;
    }
  }
  host.screenOnly = host.size.tier === 'relay' || host.bundle ? 0 : pictures.length;
  if (state.host !== host) return;
  hubConnect(false);
}

/* Images: read from this device once. A quiz of 500 KB or less (text + images) is relayed to players in 7 KB chunks.
   A bigger one is offered as one download that each player chooses to take, straight from this browser (WebRTC). */
const IMG_CHUNK = 7000;
const P2P_CHUNK = 16 * 1024; // bytes per data-channel message
const P2P_MAX_ACTIVE = 3; // downloads served at the same time; the rest wait in line

async function hostLoadImages(host) {
  const ids = [...new Set(host.quiz.questions.filter(question => question.image).map(question => question.image.id))];
  for (const id of ids) {
    const data = await getMedia(id);
    host.images[id] = data ? { data, relay: false } : null;
  }
  host.imagesMissing = Object.values(host.images).filter(item => !item).length;
}

function hostImageNote(host) {
  const plural = count => `${count} image${count === 1 ? '' : 's'}`;
  const lines = [];
  if (host.bundle)
    lines.push(
      `Quiz size ${formatBytes(host.size.total)}. Players can download the ${plural(host.bundle.count)} (${formatBytes(host.bundle.blob.size)}) straight from this browser; pictures do not go through the server.`
    );
  if (host.screenOnly)
    lines.push(
      `${plural(host.screenOnly)} will show on this screen only: this browser cannot offer direct downloads, and the quiz is over 500 KB.`
    );
  if (host.imagesMissing)
    lines.push(`${plural(host.imagesMissing)} could not be found on this device and will not be shown.`);
  const live = host.bundle ? `<p class="room-code-help" data-p2p-host>${escapeHTML(hostP2PLine(host))}</p>` : '';
  return lines.map(line => `<p class="room-code-help">${escapeHTML(line)}</p>`).join('') + live;
}

/* ---------- Direct downloads (peer to peer) ----------
   The bundle holds the pictures only (never the questions or the answer key): [4-byte header length][header JSON][image bytes...].
   Photos are already compressed when added, so the bundle is sent as it is. The hub carries only the sealed WebRTC handshake. */
async function buildQuizBundle(host) {
  const ids = Object.keys(host.images).filter(id => host.images[id]);
  const parts = [];
  const imgs = [];
  for (const id of ids) {
    const blob = dataToBlob(host.images[id].data);
    imgs.push({ id, bytes: blob.size, type: blob.type });
    parts.push(blob);
  }
  const head = new TextEncoder().encode(JSON.stringify({ v: 1, imgs }));
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, head.length);
  return { blob: new Blob([length, head, ...parts]), count: imgs.length };
}

function hostP2PLine(host) {
  const p2p = host.p2p;
  const active = p2p ? p2p.active.size : 0;
  const waiting = p2p ? p2p.queue.length : 0;
  return `Direct downloads: ${active} in progress, ${waiting} waiting, ${p2p?.served || 0} finished${p2p?.failed ? `, ${p2p.failed} failed` : ''}.`;
}

function updateHostP2PLine() {
  const host = state.host;
  const line = host && $('[data-p2p-host]');
  if (line) line.textContent = hostP2PLine(host);
}

function hostP2POffer(playerId, sdp) {
  const host = state.host;
  if (!host?.bundle) {
    hostSend({ type: 'p2p_fail', error: 'This room is not offering a direct download.' }, playerId);
    return;
  }
  if (typeof sdp !== 'string' || sdp.length > 9000 || !host.players.some(player => player.id === playerId)) return;
  const p2p = (host.p2p ||= { active: new Map(), queue: [], served: 0, failed: 0 });
  if (p2p.active.has(playerId) || p2p.queue.some(item => item.id === playerId)) return;
  p2p.queue.push({ id: playerId, sdp });
  hostP2PPump();
}

function hostP2PDrop(playerId) {
  const p2p = state.host?.p2p;
  if (!p2p) return;
  p2p.queue = p2p.queue.filter(item => item.id !== playerId);
  const entry = p2p.active.get(playerId);
  if (entry) {
    try {
      entry.pc?.close();
    } catch {
      /* already closed */
    }
  }
}

function hostP2PPump() {
  const host = state.host;
  const p2p = host?.p2p;
  if (!p2p) return;
  while (p2p.active.size < P2P_MAX_ACTIVE && p2p.queue.length) hostP2PStart(host, p2p.queue.shift());
  p2p.queue.forEach((item, index) => hostSend({ type: 'p2p_wait', position: index + 1 }, item.id));
  updateHostP2PLine();
}

async function hostP2PStart(host, { id, sdp }) {
  const p2p = host.p2p;
  const entry = { pc: null, done: false };
  p2p.active.set(id, entry);
  const finish = (ok, error) => {
    if (entry.done) return;
    entry.done = true;
    window.clearTimeout(entry.timer);
    try {
      entry.pc?.close();
    } catch {
      /* already closed */
    }
    p2p.active.delete(id);
    if (ok) p2p.served += 1;
    else {
      p2p.failed += 1;
      if (state.host === host) hostSend({ type: 'p2p_fail', error: error || 'The direct connection failed.' }, id);
    }
    if (state.host === host) hostP2PPump();
  };
  entry.timer = window.setTimeout(() => finish(false, 'The download took too long.'), 15 * 60 * 1000);
  try {
    const pc = new RTCPeerConnection({ iceServers: P2P_ICE });
    entry.pc = pc;
    pc.ondatachannel = event => hostP2PSend(host, event.channel, finish);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') finish(false);
    };
    await pc.setRemoteDescription({ type: 'offer', sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    await iceDone(pc);
    if (entry.done) return;
    hostSend({ type: 'p2p_answer', sdp: trimSdp(pc.localDescription.sdp) }, id);
  } catch {
    finish(false);
  }
}

async function hostP2PSend(host, channel, finish) {
  channel.binaryType = 'arraybuffer';
  channel.bufferedAmountLowThreshold = 512 * 1024;
  channel.onclose = () => finish(false);
  try {
    if (channel.readyState !== 'open')
      await new Promise((resolve, reject) => {
        channel.onopen = resolve;
        channel.onerror = reject;
      });
    const { blob, count } = host.bundle;
    channel.send(JSON.stringify({ type: 'start', size: blob.size, count }));
    for (let at = 0; at < blob.size; at += P2P_CHUNK) {
      if (channel.readyState !== 'open') throw new Error('closed');
      if (channel.bufferedAmount > 1024 * 1024)
        await new Promise(resolve => {
          channel.onbufferedamountlow = () => {
            channel.onbufferedamountlow = null;
            resolve();
          };
        });
      channel.send(await blob.slice(at, at + P2P_CHUNK).arrayBuffer());
    }
    channel.send(JSON.stringify({ type: 'end' }));
    await new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('no confirmation')), 30000);
      channel.onmessage = event => {
        if (event.data === 'ok') {
          window.clearTimeout(timer);
          resolve();
        }
      };
    });
    finish(true);
  } catch {
    finish(false);
  }
}

function hostSendImage(id, to) {
  const info = state.host?.images[id];
  if (!info?.relay) return;
  const count = Math.ceil(info.data.length / IMG_CHUNK);
  for (let i = 0; i < count; i += 1)
    hostSend({ type: 'img', id, i, n: count, data: info.data.slice(i * IMG_CHUNK, (i + 1) * IMG_CHUNK) }, to);
}

// Sends an image to the players who do not have it yet: one broadcast when nobody has it, otherwise one player at a time.
function hostShareImage(id, to) {
  const host = state.host;
  if (!host?.images[id]?.relay) return;
  const have = (host.imgHave[id] ||= new Set());
  const missing = to ? (have.has(to) ? [] : [{ id: to }]) : host.players.filter(player => !have.has(player.id));
  if (!missing.length) return;
  missing.forEach(player => have.add(player.id));
  if (!to && missing.length === host.players.length) hostSendImage(id);
  else missing.forEach(player => hostSendImage(id, player.id));
}

/* ---------- Direct links for the game itself ----------
   Each player opens a WebRTC data channel to the host right after joining. While it is open, that player's answers and the
   host's replies to that player skip the hub, so a game costs a few requests per player instead of several per question.
   Broadcasts (question, reveal, results) still use the hub: one message reaches everyone. If a link cannot open or drops,
   that player simply stays on the hub. */
const GAME_LINK_MAX = 60; // direct links one host browser keeps open; more players than this use the hub
const GAME_LINK_PARALLEL = 6; // handshakes handled at the same time
const GAME_LINK_TRIES = 4; // direct-link offers one player may send within GAME_LINK_WINDOW (a retry after a drop is fine, a loop is not)
const GAME_LINK_WINDOW = 60000;
const PLAYER_MSG_BURST = 20; // messages one player may send the host within PLAYER_MSG_WINDOW, on a direct link or the hub
const PLAYER_MSG_WINDOW = 5000;

// One counter per player for everything that player sends the host. The Worker throttles hub traffic, but a direct link
// never reaches the Worker and lan-hub.mjs has no throttle, so the host's browser enforces the limit itself. Messages over
// the limit are not counted again, so a flood cannot grow the list.
function hostPlayerAllowed(host, playerId) {
  const now = Date.now();
  const rate = (host.rate ||= new Map());
  const recent = (rate.get(playerId) || []).filter(time => now - time < PLAYER_MSG_WINDOW);
  const allowed = recent.length < PLAYER_MSG_BURST;
  if (allowed) recent.push(now);
  rate.set(playerId, recent);
  return allowed;
}

const hostDirectCount = host => {
  let open = 0;
  host.direct.forEach(entry => {
    if (entry.channel?.readyState === 'open') open += 1;
  });
  return open;
};
const hostDirectLine = host =>
  `Direct links: ${hostDirectCount(host)} of ${host.players.length} players (the others use the server).`;
const hostDirectNote = host => `<p class="room-code-help" data-direct-host>${escapeHTML(hostDirectLine(host))}</p>`;

function updateHostDirectLine() {
  const host = state.host;
  const line = host && $('[data-direct-host]');
  if (line) line.textContent = hostDirectLine(host);
}

function hostGameOffer(playerId, sdp, n) {
  const host = state.host;
  if (!host || !window.RTCPeerConnection || typeof sdp !== 'string' || sdp.length > 9000) return;
  if (!host.players.some(player => player.id === playerId)) return;
  const now = Date.now();
  const recent = ((host.linkTries ||= new Map()).get(playerId) || []).filter(time => now - time < GAME_LINK_WINDOW);
  host.linkTries.set(playerId, recent);
  if (recent.length >= GAME_LINK_TRIES) return;
  recent.push(now);
  // The hub stamps the offer with the sender's own id, so a new offer from a player who still has a link means that player
  // lost its end of it (the host may not have noticed yet). The old link is replaced rather than kept until it times out.
  if (host.direct.has(playerId)) hostGameDrop(playerId);
  if (host.direct.size >= GAME_LINK_MAX) return;
  const entry = { pc: null, channel: null, timer: 0, n: Number.isInteger(n) ? n : undefined };
  host.direct.set(playerId, entry);
  (host.gameQueue ||= []).push({ playerId, sdp, entry });
  hostGamePump();
}

function hostGamePump() {
  const host = state.host;
  if (!host) return;
  host.gameBusy ||= 0;
  while (host.gameBusy < GAME_LINK_PARALLEL && host.gameQueue?.length) {
    const job = host.gameQueue.shift();
    host.gameBusy += 1;
    hostGameStart(host, job).finally(() => {
      host.gameBusy -= 1;
      if (state.host === host) hostGamePump();
    });
  }
}

async function hostGameStart(host, { playerId, sdp, entry }) {
  const drop = () => hostGameDrop(playerId, entry);
  try {
    const pc = new RTCPeerConnection({ iceServers: P2P_ICE });
    entry.pc = pc;
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') drop();
    };
    pc.ondatachannel = event => {
      entry.channel = event.channel;
      event.channel.onopen = updateHostDirectLine;
      event.channel.onclose = drop;
      event.channel.onmessage = message => hostDirectMessage(host, playerId, message.data);
    };
    await pc.setRemoteDescription({ type: 'offer', sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    await iceDone(pc);
    if (state.host !== host || host.direct.get(playerId) !== entry) {
      pc.close();
      return;
    }
    hostSend({ type: 'game_answer', sdp: trimSdp(pc.localDescription.sdp), n: entry.n }, playerId); // n tells the player which of its attempts this answers
    entry.timer = window.setTimeout(() => {
      if (entry.channel?.readyState !== 'open') drop();
    }, 15000);
  } catch {
    drop();
  }
}

function hostGameDrop(playerId, entry) {
  const host = state.host;
  const found = entry || host?.direct.get(playerId);
  if (!host || !found) return;
  window.clearTimeout(found.timer);
  try {
    found.pc?.close();
  } catch {
    /* already closed */
  }
  if (host.direct.get(playerId) === found) host.direct.delete(playerId);
  host.gameQueue = (host.gameQueue || []).filter(job => job.entry !== found);
  updateHostDirectLine();
}

// Only answers are accepted on a direct link, and only for the player the link was opened for (the channel is bound to that
// player's id when it opens, and the player's own DTLS key authenticates it). A player over the message limit loses the link
// and carries on through the hub, where the Worker throttles it. The panel is redrawn only when an answer was accepted.
function hostDirectMessage(host, playerId, data) {
  if (state.host !== host || typeof data !== 'string') return;
  if (!hostPlayerAllowed(host, playerId)) {
    hostGameDrop(playerId);
    return;
  }
  if (data.length > 2000) return;
  let message;
  try {
    message = JSON.parse(data);
  } catch {
    return;
  }
  if (message?.type === 'answer') {
    if (host.paced) {
      if (pacedAnswer(playerId, message.optionIndex, message.index, message.pu)) scheduleHostRender();
    } else if (hostAnswer(playerId, message.optionIndex, message.index, message.pu)) hostUpdateAnswered(host);
  } else if (message?.type === 'next' && host.paced && pacedNext(playerId, message.index)) scheduleHostRender();
}

function hubConnect(keepCode) {
  const host = state.host;
  if (!host) return;
  if (!keepCode) host.code = makeCode();
  host.boardSig = '';
  host.boardDirty = true;
  const ws = new WebSocket(
    getWebSocketUrl(getApiBase(), `/room/${host.code}`, {
      role: 'host',
      token: host.token,
      expires: String(host.expiresAt),
      ...(host.joinHash ? { jh: host.joinHash } : {}),
    })
  );
  host.ws = ws;
  ws.addEventListener('open', () => {
    host.opened = true;
    host.boardDirty = true;
    if (host.locked) ws.send(JSON.stringify({ lock: true }));
    if (host.resumeStatus) {
      host.status = host.resumeStatus;
      delete host.resumeStatus;
      hostResumeTimers(host);
    } else if (host.status === 'connecting' || host.status === 'reconnecting')
      host.status = host.questionIndex < 0 ? 'waiting' : host.lesson ? 'live' : host.paced ? 'paced' : 'review';
    hostRememberRoom(host);
    hostSaveGame(host);
    renderHostPanel();
  });
  ws.addEventListener('message', event => hostOnHub(event.data));
  ws.addEventListener('close', event => {
    if (state.host !== host) return;
    if (event.reason === 'replaced' || host.moved) {
      hostMovedAway(host);
      return;
    }
    if (!host.opened) {
      if (++host.tries < 4) return hubConnect(false);
      host.status = 'disconnected';
      return renderHostPanel();
    }
    host.status = 'reconnecting';
    renderHostPanel();
    window.setTimeout(() => hubConnect(true), 1500);
  });
}

// A message for one player goes over that player's direct link when it is open (no server request); everything else,
// including every broadcast (one relay message reaches all players), goes through the hub.
function hostSend(d, to) {
  const host = state.host;
  if (!host) return;
  host.sendQueue = (host.sendQueue || Promise.resolve())
    .then(async () => {
      const body = typeof d === 'function' ? d() : d;
      const channel = to ? host.direct?.get(to)?.channel : null;
      if (channel?.readyState === 'open') {
        try {
          channel.send(JSON.stringify(body));
          return;
        } catch {
          /* fall back to the hub */
        }
      }
      const sealed = await seal(host.ck, body);
      if (host.ws?.readyState === WebSocket.OPEN) host.ws.send(JSON.stringify(to ? { d: sealed, to } : { d: sealed }));
    })
    .catch(() => {});
}

const hostMediaOffer = host => (host.bundle ? { bytes: host.bundle.blob.size, count: host.bundle.count } : null);

function hostQuestionMessage(host, index = host.questionIndex) {
  if (host.lesson) return hostSlideMessage(host);
  const question = host.quiz.questions[index];
  const info = question.image ? host.images[question.image.id] : null;
  const image = info
    ? { id: question.image.id, alt: question.image.alt, relay: info.relay, p2p: Boolean(host.bundle) }
    : null;
  return {
    type: 'question',
    index,
    total: host.quiz.questions.length,
    prompt: question.prompt,
    options: question.options,
    seconds: host.quiz.secondsPerQuestion,
    pre: Math.max(0, (host.opensAt || 0) - Date.now()),
    anim: host.quiz.animation || '',
    left: host.endsAt ? Math.max(0, host.endsAt - Date.now()) : null,
    image,
    ...(isMulti(question) ? { multi: true } : {}),
    ...(isText(question) ? { kind: 'text' } : {}),
    ...(isSpecial(question) ? qkPublic(question) : {}),
    ...(gameUsed(host.rules) ? { rules: host.rules } : {}),
    ...(host.revealEnd ? { hide: true } : {}),
  };
}

function hostOnHub(raw) {
  const host = state.host;
  let message;
  try {
    message = JSON.parse(raw);
  } catch {
    return;
  }
  if (!host) return;
  if (message.t === 'moved') {
    host.moved = true;
    return;
  }
  if (message.t === 'join') {
    if (message.name === REMOTE_NAME && !host.players.some(player => player.id === message.id)) {
      (host.remotePending ||= new Set()).add(message.id);
      return;
    } // waits for the remote secret
    if (!host.players.some(player => player.id === message.id)) {
      if (host.roster) {
        // Class list: wait until the player picks their name and types their code (hostClaim in 07c-modes.js).
        (host.pending ||= new Map()).set(message.id, { tries: 0 });
        hostSend(
          { type: 'claim', className: host.roster.name, title: host.quiz.title, students: rosterList(host) },
          message.id
        );
        scheduleHostRender();
        return;
      }
      host.players.push({
        id: message.id,
        name: hostUniqueName(host, message.name),
        score: 0,
        answered: false,
        results: [],
      });
      host.boardDirty = true;
    }
    hostAdmit(host, message.id);
  } else if (message.t === 'leave') {
    if (host.remotes?.delete(message.id) || host.remotePending?.delete(message.id)) return;
    hostP2PDrop(message.id);
    hostGameDrop(message.id);
    host.rate?.delete(message.id);
    host.linkTries?.delete(message.id);
    host.pending?.delete(message.id);
    if (host.status === 'waiting') {
      host.players = host.players.filter(player => player.id !== message.id);
      host.boardDirty = true;
    }
  } else if (message.t === 'p') {
    // Checked before decrypting, and nothing is redrawn for a message that changes nothing (lan-hub.mjs has no throttle).
    if (!hostPlayerAllowed(host, message.id)) return;
    if (host.remotes?.has(message.id) || host.remotePending?.has(message.id)) {
      unseal(host.ck, message.d)
        .then(data => {
          if (state.host === host) hostRemoteMessage(host, message.id, data);
        })
        .catch(() => {});
      return;
    }
    unseal(host.ck, message.d)
      .then(data => {
        if (state.host !== host) return;
        if (data?.type === 'claim') {
          if (host.roster && hostClaim(host, message.id, data.sid, data.code)) scheduleHostRender();
          return;
        }
        if (host.pending?.has(message.id)) return; // not in the game until they sign in with their code
        if (data?.type === 'answer') {
          if (host.paced) {
            if (pacedAnswer(message.id, data.optionIndex, data.index, data.pu)) scheduleHostRender();
          } else if (hostAnswer(message.id, data.optionIndex, data.index, data.pu)) hostUpdateAnswered(host);
        } else if (data?.type === 'next') {
          if (host.paced && pacedNext(message.id, data.index)) scheduleHostRender();
        } else if (data?.type === 'p2p_offer') hostP2POffer(message.id, data.sdp);
        else if (data?.type === 'game_offer') hostGameOffer(message.id, data.sdp, data.n);
      })
      .catch(() => {});
    return;
  }
  scheduleHostRender();
}

// Lets a player into the room: their team, the lobby, and whatever is on screen right now (a reconnect lands where the game is).
function hostAdmit(host, id) {
  const message = { id };
  hostTeamAssign(
    host,
    host.players.find(player => player.id === message.id)
  );
  const me = host.players.find(player => player.id === message.id);

  hostSend(
    {
      type: 'lobby',
      name: me?.name,
      code: host.code,
      title: host.quiz.title,
      points: pointsRuleText(host.rules),
      playerCount: host.players.length,
      status: host.status === 'live' ? 'live' : 'waiting',
      playerId: message.id,
      media: hostMediaOffer(host),
      team: hostTeamInfo(host, message.id),
    },
    message.id
  );
  if (host.quiz.passage) hostSendPassage(host, message.id);
  if (host.status === 'live') {
    const shown = host.quiz.questions[host.questionIndex].image;
    if (shown) hostShareImage(shown.id, message.id);
    hostSend(() => hostQuestionMessage(host), message.id);
    const back = host.players.find(player => player.id === message.id);
    if (back && host.answers[message.id])
      hostSend({ type: 'answer_ack', score: back.score, index: host.questionIndex }, message.id);
  } else if (host.status === 'paced') pacedJoin(host, message.id);
  else if (host.status === 'review' && host.revealMsg) {
    // A player who reconnects during the answer screen gets their own result again, then the shared reveal.
    const back = host.players.find(player => player.id === message.id);
    if (back?.fx && gameUsed(host.rules))
      hostSend(
        {
          type: 'me',
          index: host.questionIndex,
          ...back.fx,
          score: back.score,
          place: 1 + host.players.filter(item => item.score > back.score).length,
          of: host.players.length,
        },
        message.id
      );
    hostSend(host.revealMsg, message.id);
  } else if (host.status === 'finished' && !host.lesson)
    hostSend({ type: 'finished', scores: host.scores, teams: hostTeamBoard(host), title: host.quiz.title }, message.id);
  else if (host.status === 'waiting')
    hostSend({
      type: 'lobby',
      code: host.code,
      title: host.quiz.title,
      playerCount: host.players.length,
      status: 'waiting',
      media: hostMediaOffer(host),
    });
  scheduleHostRender();
}

// Returns true only when the answer was recorded. `index` is the question the player was looking at: an answer that
// arrives late (a slow hub frame, a direct link that overtook it) never counts for the next question. A player's own
// browser always sends it; a missing index (an older page still open during an update) is read as the current question.
function hostAnswer(id, optionIndex, index, pu) {
  const host = state.host;
  const player = host.players.find(item => item.id === id);
  const question = host.quiz.questions[host.questionIndex];
  const choice = cleanChoice(question, optionIndex);
  if (host.status !== 'live' || !player || host.answers[id] || choice === null) return false;
  if (index !== undefined && index !== host.questionIndex) return false;
  host.answers[id] = { optionIndex: choice, elapsed: Math.max(0, Date.now() - host.startedAt), pu: cleanArmed(pu) };
  player.answered = true;
  host.answeredCount += 1;
  hostSend({ type: 'answer_ack', score: host.revealEnd ? undefined : player.score, index: host.questionIndex }, id);
  if (host.answeredCount >= host.players.length) hostReveal();
  return true;
}

function hostQuestion(index) {
  const host = state.host;
  if (host.paced) return pacedStart(host);
  if (host.lesson) return hostSlide(index);
  if (index >= host.quiz.questions.length) return hostEnd();
  const seconds = host.quiz.secondsPerQuestion;
  // Optional countdown: players see 3-2-1 first, the question (and its timer and the speed bonus) starts at opensAt.
  const pre = host.quiz.countdownSeconds * 1000;
  const opensAt = Date.now() + pre;
  window.clearTimeout(host.timer);
  window.clearTimeout(host.tick);
  host.breakEndsAt = null;
  Object.assign(host, {
    status: 'live',
    questionIndex: index,
    answers: {},
    answeredCount: 0,
    opensAt,
    startedAt: opensAt,
    endsAt: seconds ? opensAt + seconds * 1000 : null,
    currentPrompt: host.quiz.questions[index].prompt,
    currentImage: host.quiz.questions[index].image || null,
  });
  host.players.forEach(player => {
    player.answered = false;
  });
  if (seconds) host.timer = window.setTimeout(hostReveal, pre + seconds * 1000);
  if (pre)
    window.setTimeout(() => {
      if (state.host === host && host.questionIndex === index) renderHostPanel();
    }, pre + 50);
  if (host.currentImage) hostShareImage(host.currentImage.id);
  hostSend(() => hostQuestionMessage(host));
  renderHostPanel();
}

// --- teacher leaderboard: richer than hostBoard (which is the small list sent to players) ---
// Two players with the same name would be indistinguishable in a class list, so the later one gets "(2)", "(3)"...
function hostUniqueName(host, name) {
  const taken = new Set(host.players.map(player => player.name.toLowerCase()));
  let candidate = name;
  for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) candidate = `${name} (${n})`;
  return candidate;
}

// Ranked rows: score first, then name. Equal scores share a rank (1, 1, 3).
function hostStandings(host) {
  const rows = host.players
    .map(player => ({ id: player.id, name: player.name, team: player.team, score: player.score }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  rows.forEach((row, index) => {
    row.rank = index && row.score === rows[index - 1].score ? rows[index - 1].rank : index + 1;
  });
  return rows;
}

function hostLeaderboardHTML(host, players) {
  const revealed = host.qStats.filter(Boolean).length;
  const holdBack = host.revealEnd && host.status !== 'finished' && host.status !== 'paced';
  if ((!revealed && host.status !== 'live') || holdBack) {
    const waiting = host.pending?.size || 0;
    const missing = host.roster
      ? host.roster.students.filter(s => !host.players.some(p => p.sid === s.id)).map(s => s.name)
      : [];
    const classNote = host.roster
      ? `<p class="room-code-help"><span>Class list:</span> <strong translate="no">${escapeHTML(host.roster.name)}</strong>. ${waiting ? `<span>${waiting} signing in now.</span> ` : ''}${missing.length ? `<span>Not here yet:</span> <span translate="no">${escapeHTML(missing.slice(0, 12).join(', '))}</span>${missing.length > 12 ? ` <span>and ${missing.length - 12} more</span>` : ''}` : '<span>Everyone is here.</span>'}</p>`
      : '';
    return `${classNote}<div class="player-list"><div class="player-list-head"><span>PLAYERS IN ROOM</span><span>${players.length}</span></div>${players.length ? players.map(player => `<div class="player-row"><span>${escapeHTML(player.name)}${host.teams && player.team != null ? ` · ${TEAM_NAMES[player.team]}` : ''}</span><span>${player.answered ? '✓ Answered' : 'Ready'} ${kickButtonHTML(player)}</span></div>`).join('') : '<div class="player-empty">Waiting for the first player to join…</div>'}</div>`;
  }
  // Nickname and points, nothing else (the same list the server keeps for 7 days). Student-paced rooms show each player's progress
  // instead, and a Hide/Show button lets the host clear the table off a shared screen.
  if (host.status === 'paced') return pacedProgressHTML(host);
  const rows = hostStandings(host)
    .map(
      row =>
        `<div class="lb-row"><span class="lb-rank">${row.rank}</span><span class="lb-name">${escapeHTML(row.name)}${host.teams && row.team != null ? ` · ${TEAM_NAMES[row.team]}` : ''}${host.status === 'finished' ? '' : kickButtonHTML(row)}</span><strong class="lb-score">${row.score.toLocaleString()}</strong></div>`
    )
    .join('');
  const hidden = Boolean(host.lbHidden);
  // Animation packs only replay the row entrance when the standings change, not on every redraw of the panel (joins, answer
  // counts): replaying it on 100 rows each time tripled CPU use on slow laptops.
  const lbSig = hostStandings(host)
    .map(row => `${row.id}:${row.score}`)
    .join(',');
  const enter = host.lbSig !== lbSig;
  host.lbSig = lbSig;
  const bar = `<div class="player-list-head lb-bar"><span>LEADERBOARD</span><span class="lb-bar-side">${players.length} ${players.length === 1 ? 'player' : 'players'}<button class="small-button" data-lb-toggle aria-expanded="${!hidden}">${hidden ? 'Show' : 'Hide'}</button></span></div>`;
  return `${hostTeamsHTML(host)}<div class="player-list lb">${bar}${hidden ? '' : `<div class="lb-scroll${enter ? ' lb-enter' : ''}"><div class="lb-row lb-head"><span class="lb-rank">#</span><span class="lb-name">NICKNAME</span><span class="lb-score">POINTS</span></div>${rows}</div>`}</div>`;
}

const kickButtonHTML = player =>
  `<button class="small-button kick-button" type="button" data-kick="${escapeHTML(player.id)}" aria-label="Remove ${escapeHTML(player.name)} from the room" title="Remove from the room">Remove</button>`;

// Removes a player: the hub closes their connection and refuses them if they try to come back with the same identity.
function hostKick(id) {
  const host = state.host;
  const player = host?.players.find(item => item.id === id);
  if (
    !player ||
    !window.confirm(
      i18nT(`Remove "${player.name}" from the room? They cannot come back with this nickname's connection.`)
    )
  )
    return;
  if (host.ws?.readyState === WebSocket.OPEN) host.ws.send(JSON.stringify({ kick: id }));
  hostP2PDrop(id);
  hostGameDrop(id);
  host.rate?.delete(id);
  host.players = host.players.filter(item => item.id !== id);
  delete host.answers[id];
  host.boardDirty = true;
  toast(`${player.name} was removed.`, 'success');
  renderHostPanel();
}

function hostToggleLock() {
  const host = state.host;
  if (!host) return;
  host.locked = !host.locked;
  if (host.ws?.readyState === WebSocket.OPEN) host.ws.send(JSON.stringify({ lock: host.locked }));
  toast(
    host.locked ? 'Room locked: nobody new can join. Players who drop out can still come back.' : 'Room unlocked.',
    'success'
  );
  renderHostPanel();
}

// Results as a spreadsheet: one row per player with every question marked right (1), wrong (0) or not answered (blank),
// plus the share of the class that got each question right. Built in this browser; nothing is uploaded.
function hostResultsCSV(format = 'csv') {
  const host = state.host;
  if (!host || host.lesson) return;
  const questions = host.quiz.questions;
  const head = [
    'Rank',
    'Nickname',
    ...(host.teams ? ['Team'] : []),
    'Points',
    'Correct',
    'Answered',
    ...questions.map((q, i) => `Q${i + 1}`),
  ];
  const rows = hostStandings(host).map(row => {
    const log = host.log[row.id] || [];
    // Right (1) or wrong (0); polls, open answers and word clouds keep what the player wrote or picked.
    const marks = questions.map((q, i) =>
      log[i] == null ? '' : !isScored(q) ? qkChoiceText(q, log[i]) : choiceOk(q, log[i]) ? 1 : 0
    );
    return [
      row.rank,
      row.name,
      ...(host.teams ? [row.team != null ? TEAM_NAMES[row.team] : ''] : []),
      row.score,
      marks.filter(m => m === 1).length,
      marks.filter(m => m !== '').length,
      ...marks,
    ];
  });
  const pct = questions.map((q, i) => {
    const got = host.players.map(p => (host.log[p.id] || [])[i]).filter(a => a != null);
    return got.length && isScored(q)
      ? `${Math.round((100 * got.filter(a => choiceOk(q, a)).length) / got.length)}%`
      : '';
  });
  const blank = host.teams ? ['', '', '', '', '', ''] : ['', '', '', '', ''];
  const prompts = questions.map(q => String(q.prompt || '').slice(0, 200));
  downloadTable(
    `${String(host.quiz.title || 'live-quiz')
      .replace(/[^0-9A-Za-z\u00C0-\uFFFF]+/g, '-')
      .slice(0, 60)}-results.csv`,
    [head, ...rows, [], ['% correct', ...blank.slice(1), ...pct], ['Question', ...blank.slice(1), ...prompts]],
    format
  );
}

// Leaving keeps the nickname and points list on the server for 7 days (see 08c-board.js); the CSV button keeps a full copy.
function hostLeave() {
  if (state.host?.boardSig) toast('Leaderboard kept for 7 days. Open it from your dashboard.', 'success');
  exitHost();
}

function hostBoard(host) {
  return host.players.map(({ id, name, score }) => ({ id, name, score })).sort((a, b) => b.score - a.score);
}

function hostReveal() {
  const host = state.host;
  if (!host || host.status !== 'live') return;
  window.clearTimeout(host.timer);
  const question = host.quiz.questions[host.questionIndex];
  const duration = host.quiz.secondsPerQuestion * 1000;
  // Anonymous vote counts for the teacher's bar chart: per option, or right/wrong for a typed answer. Never sent to players.
  const stat = {
    right: 0,
    got: 0,
    total: host.players.length,
    counts:
      isText(question) || (isSpecial(question) && question.kind !== 'poll') ? null : question.options.map(() => 0),
    texts: question.kind === 'open' || question.kind === 'cloud' ? [] : null,
  };
  for (const player of host.players) {
    const answer = host.answers[player.id];
    const ok = choiceOk(question, answer?.optionIndex);
    (host.log[player.id] ||= [])[host.questionIndex] = answer ? answer.optionIndex : null;
    if (answer && stat.counts)
      choiceList(answer.optionIndex).forEach(index => {
        if (index < stat.counts.length) stat.counts[index] += 1;
      });
    if (answer && stat.texts) stat.texts.push(String(answer.optionIndex));
    player.fx = scoreAnswer(host.rules, hostPS(host, player), {
      answered: Boolean(answer),
      ok,
      elapsed: answer ? answer.elapsed : 0,
      duration,
      armed: answer?.pu,
      part: host.rules.pts?.partial && answer ? partialCredit(question, answer.optionIndex) : 0,
      neutral: !isScored(question),
    });
    player.score = addPoints(player.score, player.fx.gained);
    if (ok) stat.right += 1;
    if (answer) stat.got += 1;
  }
  host.qStats[host.questionIndex] = stat;
  host.status = 'review';
  host.scores = hostBoard(host);
  host.boardDirty = true;
  // Review and "student chooses" keep the break setting (0 = the teacher presses Next); Quick moves on after QUICK_MS (02c-game.js).
  const pause = host.rules.after === 'quick' ? QUICK_MS : host.quiz.breakSeconds * 1000;
  host.breakEndsAt = pause ? Date.now() + pause : null;
  // With streaks or power-ups each player first gets their own small result, then the shared reveal; the player's screen uses both.
  if (gameUsed(host.rules)) {
    const places = new Map();
    host.scores.forEach((entry, idx) =>
      places.set(
        entry.id,
        idx && entry.score === host.scores[idx - 1].score ? places.get(host.scores[idx - 1].id) : idx + 1
      )
    );
    host.players.forEach(player =>
      hostSend(
        {
          type: 'me',
          index: host.questionIndex,
          ...player.fx,
          score: player.score,
          place: places.get(player.id) || 1,
          of: host.players.length,
        },
        player.id
      )
    );
  }
  host.revealMsg = host.revealEnd
    ? {
        type: 'reveal',
        hidden: true,
        nextIn: pause,
        last: host.questionIndex + 1 >= host.quiz.questions.length,
        index: host.questionIndex,
        total: host.quiz.questions.length,
      }
    : {
        type: 'reveal',
        nextIn: pause,
        last: host.questionIndex + 1 >= host.quiz.questions.length,
        index: host.questionIndex,
        total: host.quiz.questions.length,
        prompt: question.prompt,
        options: question.options,
        ...(isText(question) ? { accepted: question.accepted } : {}),
        ...(isSpecial(question)
          ? { kind: question.kind, answer: answerText(question), ...(isScored(question) ? {} : { unscored: true }) }
          : {}),
        correctIndex: question.correctIndex,
        correctIndexes: correctOf(question),
        explanation: question.explanation,
        scores: host.scores,
        teams: hostTeamBoard(host),
      };
  hostSend(host.revealMsg);
  if (pause) {
    // Automatic pause before the next question (or the final results). The teacher can still skip it with the button.
    host.timer = window.setTimeout(() => {
      if (state.host === host && host.status === 'review') hostQuestion(host.questionIndex + 1);
    }, pause);
    hostBreakTick(host);
  }
  renderHostPanel();
}

// Teacher-only bar chart on the answer screen: how many picked each option (no names), the right ones marked.
function hostRevealChartHTML(host) {
  const question = host.quiz.questions[host.questionIndex];
  const stat = host.qStats[host.questionIndex];
  if (!question || !stat) return '';
  const blank = Math.max(0, stat.total - stat.got);
  if (stat.texts) return qkTextsHTML(question, stat.texts);
  const rows =
    isText(question) || (isSpecial(question) && question.kind !== 'poll')
      ? [
          { label: ico('check', 'ico-s'), text: `Correct (${answerText(question)})`, n: stat.right, ok: true },
          { label: ico('x', 'ico-s'), text: 'Wrong', n: stat.got - stat.right, ok: false },
        ]
      : question.options.map((text, index) => ({
          label: String.fromCharCode(65 + index),
          text,
          n: stat.counts?.[index] || 0,
          ok: correctOf(question).includes(index),
          k: index % 6,
        }));
  if (blank) rows.push({ label: '–', text: 'No answer', n: blank, ok: false, none: true });
  const max = Math.max(1, ...rows.map(row => row.n));
  return `<div class="host-bars" aria-label="Answers per option">${rows.map(row => `<div class="host-bar-row${row.ok ? ' ok' : ''}${row.none ? ' none' : ''}"${row.k != null ? ` data-k="${row.k}"` : ''}><span class="host-bar-letter">${row.label}</span><span class="host-bar-text">${richText(row.text)}${row.ok && !isText(question) ? ` ${ico('check', 'ico-s')}` : ''}</span><span class="host-bar-track"><span class="host-bar-fill" style="width:${Math.round((row.n / max) * 100)}%"></span></span><strong class="host-bar-n">${row.n}</strong></div>`).join('')}</div>`;
}

// Top three on the final screen: nickname and points only, 2nd / 1st / 3rd like a podium.
// With teams, the teams get their own podium first (average points, so a big team has no head start).
function hostTeamPodiumHTML(host) {
  const teams = hostTeamBoard(host);
  if (!teams?.length || teams.length < 2) return '';
  const top = teams.slice(0, 3).map((row, i) => ({
    ...row,
    rank: i > 0 && row.score === teams[i - 1].score ? i : i + 1,
    team: Number(row.id.slice(5)),
  }));
  const order = top.length === 2 ? [top[1], top[0]] : [top[1], top[0], top[2]];
  return `<div class="podium podium-teams${top.length === 2 ? ' podium-two' : ''}" aria-label="Team podium">${order.map((row, slot) => (row ? `<div class="podium-slot p${Math.min(3, row.rank)} team-${row.team}" data-slot="${slot}"><span class="podium-place">${ordinal(row.rank)}</span><strong class="podium-name">${escapeHTML(row.name)}</strong><span class="podium-score">${row.score.toLocaleString()} pts average</span><span class="podium-block"></span></div>` : '<div class="podium-slot empty"></div>')).join('')}</div>`;
}

function hostPodiumHTML(host) {
  const top = hostStandings(host).slice(0, 3);
  if (!top.length) return '';
  const html = host.teams ? hostTeamPodiumHTML(host) + hostPlayerPodiumHTML(top) : hostPlayerPodiumHTML(top);
  // The rise animation plays once, the first time the final screen is drawn (later redraws show it as it is).
  const first = !host.podiumDrawn;
  host.podiumDrawn = true;
  return first
    ? html.replace(
        /class="podium((?: podium-teams)?(?: podium-two)?)"/g,
        (all, more) => `class="podium${more} podium-anim"`
      )
    : html;
}
function hostPlayerPodiumHTML(top) {
  const order = top.length === 2 ? [top[1], top[0]] : [top[1], top[0], top[2]];
  return `<div class="podium${top.length === 2 ? ' podium-two' : ''}" aria-label="Top three">${order.map((row, slot) => (row ? `<div class="podium-slot p${row.rank > 3 ? 3 : row.rank}" data-slot="${slot}"><span class="podium-place">${ordinal(row.rank)}</span><strong class="podium-name">${escapeHTML(row.name)}</strong><span class="podium-score">${row.score.toLocaleString()} pts</span><span class="podium-block"></span></div>` : '<div class="podium-slot empty"></div>')).join('')}</div>`;
}

function hostBreakText(host) {
  const left = host.breakEndsAt ? Math.ceil((host.breakEndsAt - Date.now()) / 1000) : 0;
  return host.status === 'review' && left > 0
    ? ` · ${host.questionIndex + 1 >= host.quiz.questions.length ? 'results' : 'next question'} in ${left}s`
    : '';
}
function hostBreakTick(host) {
  window.clearTimeout(host.tick);
  if (!host.breakEndsAt) return;
  tickSeconds(host, 'tick', host.breakEndsAt, seconds => {
    if (state.host !== host || host.status !== 'review') return false;
    const note = $('#hostBreakNote');
    if (note)
      note.textContent =
        seconds > 0
          ? ` · ${host.questionIndex + 1 >= host.quiz.questions.length ? 'results' : 'next question'} in ${seconds}s`
          : '';
    if (seconds <= 0) return false;
  });
}

// `reveal_answers: end`: each player's own answers and the right ones, sent once that player is finished (paced) or the quiz ends.
// Split into frames well under the 12,000-character relay limit; texts are trimmed so one question always fits a frame.
const REVIEW_FRAME_CHARS = 7000;
function hostReviewItems(host, player) {
  const log = host.log[player.id] || [];
  const cut = (text, max) => String(text ?? '').slice(0, max);
  return host.quiz.questions.map((question, i) => ({
    i,
    prompt: cut(question.prompt, 600),
    options: (question.options || []).map(option => cut(option, 200)),
    ...(isText(question) ? { accepted: question.accepted.map(text => cut(text, 160)) } : {}),
    correct: correctOf(question),
    picked: log[i] ?? null,
    ok: choiceOk(question, log[i]),
    explanation: cut(question.explanation, 600),
  }));
}
function hostSendReview(host, player) {
  if (!host.revealEnd || host.lesson || player.reviewSent) return;
  player.reviewSent = true;
  const items = hostReviewItems(host, player);
  const parts = [];
  let current = [];
  for (const item of items) {
    if (current.length && JSON.stringify([...current, item]).length > REVIEW_FRAME_CHARS) {
      parts.push(current);
      current = [];
    }
    current.push(item);
  }
  if (current.length) parts.push(current);
  parts.forEach((items_, part) =>
    hostSend({ type: 'review', part, parts: parts.length, total: items.length, items: items_ }, player.id)
  );
}

function hostEnd() {
  const host = state.host;
  if (!host || host.status === 'finished') return;
  window.clearTimeout(host.timer);
  window.clearTimeout(host.tick);
  if (host.paced) {
    host.players.forEach(player => window.clearTimeout(player.qTimer));
    host.questionIndex = host.quiz.questions.length - 1;
  }
  host.status = 'finished';
  host.revealMsg = null;
  host.scores = hostBoard(host);
  if (!host.lesson) sqSound('finish');
  host.boardDirty = true;
  host.players.forEach(player => hostSendReview(host, player));
  hostSend(
    host.lesson
      ? { type: 'lesson_end', title: host.quiz.title, deck: Boolean(host.deck) }
      : { type: 'finished', scores: host.scores, teams: hostTeamBoard(host), title: host.quiz.title }
  );
  renderHostPanel();
}

function sendHost(type) {
  const host = state.host;
  if (!host) return;
  if (type === 'start' && host.status === 'waiting' && host.players.length) hostQuestion(0);
  else if (type === 'next') {
    if (host.status === 'live') hostReveal();
    else if (host.status === 'review') hostQuestion(host.questionIndex + 1);
  } else if (type === 'end') hostEnd();
}

let qrLoader = null;
function loadQr() {
  if (window.sqQr) return Promise.resolve(window.sqQr);
  qrLoader ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/qr.js';
    script.onload = () => resolve(window.sqQr);
    script.onerror = () => {
      qrLoader = null;
      reject(new Error('QR code unavailable'));
    };
    document.head.append(script);
  });
  return qrLoader;
}

function hostQuestionMetaText(host) {
  return `Question ${host.questionIndex + 1} of ${host.quiz.questions.length} · ${host.answeredCount || 0}/${host.players.length} answered${host.status === 'review' && !host.revealEnd && host.qStats[host.questionIndex] ? ` · ${host.qStats[host.questionIndex].right} correct` : ''}`;
}

// During a host-paced live question, scores have not changed yet: update only the answered counter text node instead of rebuilding #hostStage.
function hostUpdateAnswered(host) {
  if (!host || host.status !== 'live') return;
  const meta = $('#hostAnsweredMeta');
  if (meta) meta.textContent = hostQuestionMetaText(host);
  else scheduleHostRender();
  hostRemoteSync(host);
}

// Coalesces bursts of joins, leaves or student-paced answers into at most one DOM rebuild per animation frame.
function scheduleHostRender() {
  const host = state.host;
  if (!host || host.raf) return;
  host.raf = window.requestAnimationFrame(() => {
    host.raf = 0;
    if (state.host === host) renderHostPanel();
  });
  hostSaveGame(host);
}

function renderHostPanel() {
  const host = state.host;
  if (!host) return;
  if (host.raf) {
    window.cancelAnimationFrame(host.raf);
    host.raf = 0;
  }
  hostSyncBoard(host);
  const link = host.code ? hostJoinLink(host) : '';
  if (link && host.qrFor !== link) {
    host.qrFor = link;
    host.qrSvg = '';
    loadQr()
      .then(makeQr => {
        if (state.host === host && host.qrFor === link) {
          host.qrSvg = makeQr(link);
          renderHostPanel();
        }
      })
      .catch(() => {});
  }
  const statusLabel = host.lesson
    ? lessonStatusLabel(host)
    : {
        connecting: 'Connecting…',
        waiting: 'Waiting for players',
        live: Date.now() < (host.opensAt || 0) ? 'Question starting…' : 'Question in progress',
        review: host.revealEnd ? 'Answers saved (shown at the end)' : 'Showing answers',
        paced: 'Players are working at their own pace',
        finished: 'Quiz finished',
        disconnected: 'Hub unreachable',
        reconnecting: 'Reconnecting…',
      }[host.status] || host.status;
  const players = host.players || [];
  const isWaiting = host.status === 'waiting' || host.status === 'connecting';
  const control = host.lesson
    ? lessonControlsHTML(host)
    : isWaiting
      ? `<button class="button button-primary" id="hostStartButton" ${players.length ? '' : 'disabled'}>Start quiz →</button>`
      : host.status === 'live'
        ? '<button class="button button-primary" id="hostNextButton">End question / next →</button>'
        : host.status === 'review'
          ? '<button class="button button-primary" id="hostNextButton">Next question →</button>'
          : host.status === 'paced'
            ? '<button class="button button-primary" id="hostFinishButton">Finish for everyone</button>'
            : '';
  const started = host.questionIndex >= 0;
  const roomBox = `<div class="room-code-box"><span class="room-code-label">ROOM CODE</span><strong class="room-code">${escapeHTML(host.code)}</strong>${host.qrSvg ? `<div class="qr${host.qrBig ? ' qr-big' : ''}" role="img" aria-label="QR code that opens the join link">${host.qrSvg}</div><span class="room-code-help">Scan with a phone camera to join.</span><button class="small-button" data-qr-toggle>${host.qrBig ? 'Make QR smaller' : 'Enlarge QR for the room'}</button>` : ''}<span class="room-code-help">${host.keyText ? 'Players scan the QR code or open this link (it holds the encryption key). Typing the code alone is not enough.' : `Players open ${escapeHTML(location.host)} and enter the code.`}</span><span class="room-code-help">${escapeHTML(hostJoinLink(host))}</span><button class="small-button" data-copy-link aria-label="Copy join link" title="Copy join link">${ico('copy', 'ico-s')}</button><button class="small-button" data-lock-toggle aria-pressed="${Boolean(host.locked)}">${host.locked ? 'Unlock room' : 'Lock room (no new players)'}</button></div>`;
  const statTiles = host.lesson
    ? `<div class="host-stats"><div class="host-stat"><strong>${players.length}</strong><span>Players joined</span></div><div class="host-stat"><strong>${host.quiz.slides.length}</strong><span>${host.deck ? 'Cards' : 'Slides'}</span></div><div class="host-stat"><strong>You</strong><span>Set the pace</span></div></div>`
    : `<div class="host-stats"><div class="host-stat"><strong>${players.length}</strong><span>Players joined</span></div><div class="host-stat"><strong>${host.quiz.questions.length}</strong><span>Questions</span></div><div class="host-stat"><strong>${host.quiz.secondsPerQuestion ? `${host.quiz.secondsPerQuestion}s` : '∞'}</strong><span>Per question</span></div></div>`;
  const compact = `<div class="room-compact"><span>Room code <strong>${escapeHTML(host.code)}</strong> · ${players.length} player${players.length === 1 ? '' : 's'}</span><button class="small-button" data-code-toggle>${host.showCode ? 'Hide code and QR' : 'Show code and QR'}</button><button class="small-button" data-lock-toggle aria-pressed="${Boolean(host.locked)}">${host.locked ? 'Unlock room' : 'Lock room'}</button></div>`;
  const lbScroll = $('#hostStage .lb-scroll')?.scrollTop || 0;
  $('#hostStage').innerHTML = `<div class="host-card">
    <h2>${escapeHTML(host.quiz.title)}</h2>${started ? '' : '<p>Share this room code with everyone who wants to play.</p>'}
    ${started ? compact : ''}${started && !host.showCode ? '' : roomBox}
    ${started ? '' : statTiles}
    ${hostExpiryNote(host)}
    ${hostBoardNote(host)}
    ${hostModeNote(host)}
    ${hostDirectNote(host)}
    ${hostImageNote(host)}
    ${host.remoteSecret && !host.lesson ? `<p class="room-code-help"><button class="small-button" type="button" data-remote-toggle aria-expanded="${Boolean(host.remoteOpen)}">${host.remotes?.size ? 'Phone remote connected' : 'Use your phone as a remote'}</button></p>${hostRemoteBoxHTML(host)}` : ''}
    ${host.lesson ? lessonSlideHTML(host) : host.currentPrompt ? `<div class="host-question-info"><strong>${richText(host.currentPrompt)}</strong>${host.currentImage ? mediaHTML(host.currentImage, 'Image not found on this device.') : ''}<span id="hostAnsweredMeta">${escapeHTML(hostQuestionMetaText(host))}</span></div>` : ''}
    ${!host.lesson && host.status === 'review' && !host.revealEnd ? hostRevealChartHTML(host) : ''}
    ${!host.lesson && host.status === 'finished' ? hostPodiumHTML(host) : ''}
    ${host.lesson ? '' : hostLeaderboardHTML(host, players)}
    <div class="host-controls"><span class="host-status">${escapeHTML(statusLabel)}<span id="hostBreakNote">${escapeHTML(hostBreakText(host))}</span></span><div class="heading-actions">${host.resumeKey && host.opened && host.status !== 'finished' ? '<button class="small-button" type="button" id="hostContinueButton" title="Take this game over on another phone or computer">Continue on another device</button>' : ''}${host.lesson ? '' : `<label class="check-row" style="font-size:13px;font-weight:600"><input type="checkbox" id="hostKeepDetails"${host.keepDetails !== false ? ' checked' : ''}><span>Store details (default)</span></label>`}${control}${!host.lesson && (host.status === 'finished' || host.qStats.some(Boolean)) ? '<button class="button" id="hostXlsxButton" type="button">Download results (Excel)</button><button class="button" id="hostCsvButton" type="button">CSV</button>' : ''}<button class="button button-secondary" id="hostEndButton">${host.status === 'finished' ? 'Close session' : 'Stop live session'}</button></div></div>
  </div>`;
  hydrateMedia($('#hostStage'));
  hostRemoteSync(host);
  $('[data-remote-toggle]', $('#hostStage'))?.addEventListener('click', () => {
    host.remoteOpen = !host.remoteOpen;
    if (host.remoteOpen && !host.remoteQr)
      loadQr()
        .then(makeQr => {
          if (state.host === host) {
            host.remoteQr = makeQr(hostRemoteLink(host));
            renderHostPanel();
          }
        })
        .catch(() => {});
    renderHostPanel();
  });
  $$('[data-remote-toggle]', $('#hostStage'))
    .slice(1)
    .forEach(button =>
      button.addEventListener('click', () => {
        host.remoteOpen = false;
        renderHostPanel();
      })
    );
  $('[data-remote-copy]', $('#hostStage'))?.addEventListener('click', () =>
    navigator.clipboard
      ?.writeText(hostRemoteLink(host))
      .then(() => toast('Remote link copied. Open it only on your own phone.', 'success'))
  );
  if (lbScroll) {
    const box = $('#hostStage .lb-scroll');
    if (box) box.scrollTop = lbScroll;
  }
  $('[data-lb-toggle]')?.addEventListener('click', () => {
    host.lbHidden = !host.lbHidden;
    renderHostPanel();
  });
  $('[data-code-toggle]')?.addEventListener('click', () => {
    host.showCode = !host.showCode;
    renderHostPanel();
  });
  $('[data-qr-toggle]')?.addEventListener('click', () => {
    host.qrBig = !host.qrBig;
    renderHostPanel();
  });
  $$('[data-lock-toggle]', $('#hostStage')).forEach(button => button.addEventListener('click', hostToggleLock));
  $$('[data-kick]', $('#hostStage')).forEach(button =>
    button.addEventListener('click', () => hostKick(button.dataset.kick))
  );
  $('#hostCsvButton')?.addEventListener('click', () => hostResultsCSV('csv'));
  $('#hostXlsxButton')?.addEventListener('click', () => hostResultsCSV('xlsx'));
  $('#hostContinueButton')?.addEventListener('click', () => showHostContinue(host));
  $('[data-copy-link]')?.addEventListener('click', () =>
    navigator.clipboard?.writeText(hostJoinLink(host)).then(() => toast('Join link copied.', 'success'))
  );
  $('#hostKeepDetails')?.addEventListener('change', e => {
    host.keepDetails = e.target.checked;
  });
  $('#hostStartButton')?.addEventListener('click', () => sendHost('start'));
  $('#hostNextButton')?.addEventListener('click', () => sendHost('next'));
  $('#hostEndButton')?.addEventListener('click', () => {
    const keep = host.keepDetails !== false;
    if (host.status === 'finished') {
      if (!keep) {
        if (host.ws?.readyState === WebSocket.OPEN) host.ws.send(JSON.stringify({ deleteBoard: true }));
        if (typeof boardForget === 'function' && host.code) boardForget(host.code);
        toast('Live session closed and details deleted.', 'success');
        exitHost();
        return;
      }
      hostLeave();
      return;
    }
    if (!keep) {
      if (host.ws?.readyState === WebSocket.OPEN) host.ws.send(JSON.stringify({ deleteBoard: true }));
      if (typeof boardForget === 'function' && host.code) boardForget(host.code);
      toast('Live session stopped and details deleted.', 'success');
      exitHost();
      return;
    }
    sendHost('end');
  });
  $('#hostFinishButton')?.addEventListener('click', () => sendHost('end'));
  $('[data-board-link]')?.addEventListener('click', () =>
    navigator.clipboard
      ?.writeText(boardLink(host.code))
      .then(() => toast('Leaderboard link copied.', 'success'))
      .catch(() => toast('Could not copy the link.', 'error'))
  );
  if (host.lesson) bindLessonHost(host);
}

function exitHost() {
  keepAwake(false);
  if (state.host) {
    window.clearTimeout(state.host.saveTimer);
    hostForgetRoom();
  }
  if (state.host?.raf) window.cancelAnimationFrame(state.host.raf);
  window.clearTimeout(state.host?.timer);
  window.clearTimeout(state.host?.tick);
  if (state.host) {
    state.host.opened = false;
    state.host.images = {};
    state.host.bundle = null;
  }
  state.host?.direct?.forEach(entry => {
    window.clearTimeout(entry.timer);
    try {
      entry.pc?.close();
    } catch {
      /* already closed */
    }
  });
  state.host?.p2p?.active.forEach(entry => {
    try {
      entry.pc?.close();
    } catch {
      /* already closed */
    }
  });
  if (state.host?.ws && state.host.ws.readyState < WebSocket.CLOSING) state.host.ws.close();
  state.host = null;
  setView('dashboard');
}

/* ---------- The game survives a closed tab, a sleeping laptop or a dead battery ----------
   Every few seconds while something changes, the whole game (questions, players, points, where everyone is) is sealed here with
   host.resumeKey and stored with the room on the server (PUT /room/CODE/snap, host token required). Players stay connected while
   the teacher is away. To come back, this browser keeps a small resume record (code, token and keys) in localStorage, and the
   teacher can open a "continue on another device" link that carries the same record after the #, which browsers never send.
   The record and the saved copy end with the room. Pictures are not in the copy; they are read again from this device. */
const HOST_RESUME_KEY = 'skimquiz-host-resume';
const HOST_SAVE_EVERY_MS = 4000;
// Things that cannot or should not be saved: connections, timers, pictures, crypto keys and per-connection bookkeeping.
const HOST_SKIP = new Set([
  'ws',
  'direct',
  'images',
  'bundle',
  'timer',
  'tick',
  'raf',
  'sendQueue',
  'rate',
  'pending',
  'ck',
  'p2p',
  'linkTries',
  'qrSvg',
  'qrFor',
  'saveTimer',
  'saving',
  'savedAt',
  'opened',
  'tries',
  'resumeStatus',
  'game',
  'games',
  'remotes',
  'remotePending',
  'remoteQr',
  'remoteSig',
  'remoteOpen',
]);

function hostResumeRecord(host) {
  return {
    code: host.code,
    token: host.token,
    keyText: host.keyText,
    resumeKey: host.resumeKey,
    expiresAt: host.expiresAt,
    title: host.quiz?.title || '',
    at: Date.now(),
  };
}
function hostRememberRoom(host) {
  if (!host.resumeKey || !host.keyText || !host.code) return;
  try {
    localStorage.setItem(HOST_RESUME_KEY, JSON.stringify(hostResumeRecord(host)));
  } catch {
    /* private mode: resume works only from the link */
  }
}
function hostForgetRoom() {
  try {
    localStorage.removeItem(HOST_RESUME_KEY);
  } catch {
    /* private mode */
  }
}
function hostSavedRoom() {
  try {
    const rec = JSON.parse(localStorage.getItem(HOST_RESUME_KEY) || 'null');
    if (rec && rec.expiresAt > Date.now() && /^[A-Z0-9]{4,8}$/.test(rec.code)) return rec;
  } catch {
    /* ignore */
  }
  hostForgetRoom();
  return null;
}

function hostSaveGame(host) {
  if (!host?.resumeKey || !host.code || !host.opened || host.status === 'connecting') return;
  window.clearTimeout(host.saveTimer);
  host.saveTimer = window.setTimeout(async () => {
    if (state.host !== host) return;
    try {
      const plain = JSON.parse(
        JSON.stringify(host, (key, value) =>
          HOST_SKIP.has(key) || value instanceof Map || value instanceof Set || typeof value === 'function'
            ? undefined
            : value
        )
      );
      plain.savedAt = Date.now();
      const sealed = await seal(await importKey(host.resumeKey), plain);
      await fetch(new URL(`/room/${host.code}/snap`, getApiBase()), {
        method: 'PUT',
        headers: { 'x-host-token': host.token, 'content-type': 'text/plain' },
        body: sealed,
      });
    } catch {
      /* the next change tries again */
    }
  }, HOST_SAVE_EVERY_MS);
}

// Timers do not survive; they are set again from the saved clock times.
function hostResumeTimers(host) {
  const now = Date.now();
  if (!host.lesson && host.status === 'live' && host.endsAt) {
    window.clearTimeout(host.timer);
    host.timer = window.setTimeout(hostReveal, Math.max(0, host.endsAt - now));
  }
  if (host.status === 'paced' && host.quiz.secondsPerQuestion) {
    host.players.forEach(player => {
      if (player.done || player.fb || player.qStart == null) return;
      const left = host.quiz.secondsPerQuestion * 1000 + PACED_GRACE_MS - (now - player.qStart);
      player.qTimer = window.setTimeout(
        () => {
          if (pacedResolve(host, player, player.qi, null)) scheduleHostRender();
        },
        Math.max(0, left)
      );
    });
  }
}

async function resumeHosting(rec) {
  await ensureHost();
  const response = await fetch(new URL(`/room/${rec.code}/snap`, getApiBase()), {
    headers: { 'x-host-token': rec.token },
    cache: 'no-store',
  }).catch(() => null);
  if (!response) throw new Error('Could not reach the server. Check the internet connection and try again.');
  if (response.status === 404) {
    hostForgetRoom();
    throw new Error('This live game has ended or expired.');
  }
  if (!response.ok) throw new Error('The saved game could not be opened.');
  const { d } = await response.json();
  const saved = await unseal(await importKey(rec.resumeKey), d);
  const host = Object.assign(saved, {
    ws: null,
    direct: new Map(),
    images: {},
    bundle: null,
    opened: false,
    tries: 0,
    rate: new Map(),
    pending: new Map(),
    code: rec.code,
    token: rec.token,
    keyText: rec.keyText,
    resumeKey: rec.resumeKey,
    ck: await importKey(rec.keyText),
    resumeStatus: saved.status,
    status: 'reconnecting',
    screenOnly: 0,
  });
  host.players.forEach(player => {
    player.qTimer = 0;
    player.ackTimer = 0;
  });
  state.host = host;
  setView('host');
  keepAwake(true);
  await hostLoadImages(host);
  if (state.host !== host) return;
  host.screenOnly = Object.values(host.images).filter(Boolean).length;
  if (host.lesson) useQuizAnimation('');
  else useQuizAnimation(host.quiz.animation);
  hubConnect(true);
  toast('Back in your live game. Players who stayed connected carry on.', 'success');
}

// Another tab or device took this game over: stop here (and never save over the newer copy).
function hostMovedAway(host) {
  window.clearTimeout(host.saveTimer);
  window.clearTimeout(host.timer);
  host.opened = false;
  host.resumeKey = '';
  hostForgetRoom();
  keepAwake(false);
  state.host = null;
  $('#hostStage').innerHTML =
    '<div class="play-card result-hero"><div class="result-score">⇄</div><h2>This game moved</h2><p>It continues on another tab or device now.</p><div class="actions" style="justify-content:center"><button class="button button-primary" type="button" id="hostMovedOk">Back to dashboard</button></div></div>';
  $('#hostMovedOk').addEventListener('click', () => setView('dashboard'));
}

// "Continue on another device": the same resume record, after the # of a link (shown as text and a QR code).
function hostContinueLink(host) {
  const rec = hostResumeRecord(host);
  return `${location.origin}/#host=${rec.code}.${rec.token}.${rec.keyText}.${rec.resumeKey}.${rec.expiresAt}`;
}
async function showHostContinue(host) {
  const link = hostContinueLink(host);
  const makeQr = await loadQr().catch(() => null);
  const dialog = $('#moveDialog');
  const copy = () =>
    navigator.clipboard
      ?.writeText(link)
      .then(() => toast('Link copied.', 'success'))
      .catch(() => toast('Copy did not work. Select the link and copy it.', 'error'));
  if (!dialog) {
    copy();
    return;
  }
  const title = $('#moveTitle');
  const before = title.textContent;
  title.textContent = 'Continue on another device';
  dialog.addEventListener(
    'close',
    () => {
      title.textContent = before;
    },
    { once: true }
  );
  $('#moveBody').innerHTML =
    `<p>Open this link on another phone or computer to take over this game there, with every player and point. Players stay where they are.</p>
    <p class="share-expiry-warn"><strong>This link controls your game.</strong> Don't share it with students. It stops working when the room closes.</p>
    ${makeQr ? `<div class="move-qr">${makeQr(link)}</div>` : ''}
    <div class="actions"><button class="button button-primary" type="button" id="hostContinueCopy">Copy link</button><button class="button" type="button" id="hostContinueClose">Close</button></div>`;
  $('#hostContinueCopy').addEventListener('click', copy);
  $('#hostContinueClose').addEventListener('click', () => dialog.close());
  $('#moveClose').onclick = () => dialog.close();
  if (!dialog.open) dialog.showModal();
}
