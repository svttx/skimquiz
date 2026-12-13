/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

async function joinLiveRoom(event) {
  event.preventDefault();
  const raw = $('#roomCode').value.trim();
  const found = raw.match(/#join=([A-Za-z0-9]{4,8})(?:\.([\w-]{20,}))?/);
  const code = (found ? found[1] : raw).toUpperCase();
  const keyText = found?.[2] || state.joinKey || '';
  const name = $('#playerName').value.trim();
  if (!/^[A-Z0-9]{4,8}$/.test(code))
    return setMessage('#joinMessage', 'Scan the QR code, open the join link, or paste it here.');
  if (!name) return setMessage('#joinMessage', 'Enter a player name.');
  setMessage('#joinMessage', 'Connecting to room…');
  try {
    let key = null;
    let proof = '';
    if (keyText) {
      if (!globalThis.crypto?.subtle)
        return setMessage(
          '#joinMessage',
          'This browser disables encryption on plain http. Open the https join link instead.'
        );
      key = await importKey(keyText);
      proof = await joinProof(keyText);
    }
    state.player = {
      ws: null,
      key,
      proof,
      q: Promise.resolve(),
      code,
      name,
      status: 'connecting',
      score: 0,
      answered: false,
      current: null,
      reconnectTries: 0,
      reconnecting: false,
    };
    setView('livePlayer');
    renderLivePlayer();
    playerConnect(state.player);
  } catch (error) {
    setMessage('#joinMessage', error.message);
  }
}

const PLAYER_RECONNECT_DELAYS = [1500, 3000, 5000, 10000];
const PLAYER_RECONNECT_MAX = 8;

function updateReconnectBanner(player) {
  const stage = $('#livePlayerStage');
  if (!stage) return;
  let banner = $('#liveReconnectBanner', stage);
  if (player?.reconnecting) {
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'liveReconnectBanner';
      banner.className = 'reconnect-banner';
      banner.setAttribute('role', 'status');
      stage.prepend(banner);
    }
    banner.textContent = `Reconnecting to room… (attempt ${player.reconnectTries}/${PLAYER_RECONNECT_MAX})`;
  } else banner?.remove();
}

function playerConnect(player) {
  if (state.player !== player) return;
  const params = { role: 'player', name: player.name };
  if (player.id && player.rkey) {
    params.pid = player.id;
    params.rkey = player.rkey;
  }
  if (player.proof) params.jp = player.proof;
  const ws = new WebSocket(getWebSocketUrl(getApiBase(), `/room/${encodeURIComponent(player.code)}`, params));
  player.ws = ws;
  ws.addEventListener('open', () => {
    if (state.player !== player || player.ws !== ws) return;
    const wasReconnecting = player.reconnecting;
    player.reconnecting = false;
    player.reconnectTries = 0;
    updateReconnectBanner(player);
    if (wasReconnecting) toast('Reconnected to the room.', 'success');
    if (player.status === 'connecting') {
      setView('livePlayer');
      renderLivePlayer();
    }
  });
  ws.addEventListener('message', message => {
    if (state.player !== player || player.ws !== ws) return;
    let frame;
    try {
      frame = JSON.parse(message.data);
    } catch {
      return;
    }
    if (frame.t === 'hello') {
      player.id = frame.id;
      if (frame.rkey) player.rkey = frame.rkey;
      keepAwake(true);
    } else if (frame.t === 'denied') {
      // The hub refused this player: no key (code typed alone), locked room, removed by the host, or full. No reconnecting.
      const why = {
        key: 'This room is encrypted. Scan the host\u2019s QR code or open their join link; the code alone is not enough.',
        locked: 'The host has locked this room. Ask them to unlock it.',
        kicked: 'The host removed you from this room.',
        full: 'This room is full.',
      }[frame.why];
      player.status = 'error';
      player.error = why || String(frame.message || 'You cannot join this room.').slice(0, 200);
      keepAwake(false);
      try {
        ws.close();
      } catch {
        /* already closing */
      }
      renderLivePlayer();
    } else if (frame.t === 'hostoff') {
      player.hostAway = true;
      toast('Your teacher lost connection. Stay here: the game carries on when they are back.');
    } else if (frame.t === 'hoston') {
      if (player.hostAway) toast('Your teacher is back.', 'success');
      player.hostAway = false;
    } else if (frame.t === 'h') {
      player.q = player.q
        .then(() => unseal(player.key, frame.d))
        .then(data => {
          if (state.player === player) handlePlayerMessage(JSON.stringify(data));
        })
        .catch(() => {
          if (state.player === player) {
            player.status = 'error';
            player.error = 'This room is encrypted. Open the host\u2019s join link to play.';
            renderLivePlayer();
          }
        });
    }
  });
  ws.addEventListener('close', () => {
    if (state.player !== player || player.ws !== ws) return;
    if (player.status === 'finished' || player.status === 'error') return;
    if (!player.id) {
      player.status = 'error';
      player.error = 'No live room with that code. Check it and try again.';
      renderLivePlayer();
      return;
    }
    if (player.reconnectTries < PLAYER_RECONNECT_MAX) {
      const wait = PLAYER_RECONNECT_DELAYS[Math.min(player.reconnectTries, PLAYER_RECONNECT_DELAYS.length - 1)];
      player.reconnectTries += 1;
      player.reconnecting = true;
      updateReconnectBanner(player);
      window.clearTimeout(player.reconnectTimer);
      player.reconnectTimer = window.setTimeout(() => playerConnect(player), wait);
      return;
    }
    player.reconnecting = false;
    player.status = 'disconnected';
    stopPlayerTimer();
    renderLivePlayer();
  });
  ws.addEventListener('error', () => {
    if (!player.id) setMessage('#joinMessage', 'Could not connect. Check the room code and hub address.');
  });
}

function handlePlayerMessage(raw) {
  let message;
  try {
    message = JSON.parse(raw);
  } catch {
    return;
  }
  if (!state.player) return;
  if (message.type === 'img') {
    receiveImageChunk(message);
    return;
  }
  if (message.type === 'p2p_answer') {
    playerP2PAnswer(message);
    return;
  }
  if (message.type === 'game_answer') {
    playerGameAnswer(message);
    return;
  }
  if (message.type === 'p2p_wait') {
    if (state.player.p2p?.state === 'connecting' || state.player.p2p?.state === 'waiting') {
      Object.assign(state.player.p2p, { state: 'waiting', position: Number(message.position) || 1 });
      window.clearTimeout(state.player.p2p.timer);
      updateP2PUi();
    }
    return;
  }
  if (message.type === 'p2p_fail') {
    playerP2PFail(state.player, String(message.error || 'The direct connection failed.').slice(0, 160));
    return;
  }
  if (message.type === 'passage') {
    state.player.passageExpected = true;
    playerOnPassage(message);
    return;
  }
  if (message.type === 'paced_feedback') {
    playerOnPacedFeedback(message);
    return;
  }
  if (message.type === 'slide') {
    playerOnSlide(message);
    return;
  }
  if (message.type === 'lesson_end') {
    playerOnLessonEnd(message);
    return;
  }
  if (message.type === 'error') {
    state.player.status = 'error';
    state.player.error = message.message;
    renderLivePlayer();
    return;
  }
  if (message.type === 'claim') {
    // The teacher uses a class list: pick your name and type your code before you can play.
    state.player.claim = {
      className: String(message.className || '').slice(0, 60),
      students: (Array.isArray(message.students) ? message.students : [])
        .slice(0, 200)
        .map(s => ({ i: String(s.i), n: String(s.n).slice(0, 40), taken: Boolean(s.taken) })),
      error: '',
    };
    state.player.title = message.title;
    state.player.status = 'claim';
    renderLivePlayer();
    return;
  }
  if (message.type === 'claim_bad') {
    if (state.player.claim) state.player.claim.error = String(message.why || 'That did not work.').slice(0, 120);
    state.player.claim && (state.player.claim.busy = false);
    renderLivePlayer();
    return;
  }
  if (message.type === 'lobby') {
    if (state.player.status === 'claim') {
      state.player.status = 'waiting';
      state.player.claim = null;
    }
    if (typeof message.name === 'string' && message.name) state.player.name = message.name.slice(0, 40);
    if (state.player.status === 'connecting' || state.player.status === 'waiting')
      state.player.status = message.status || 'waiting';
    state.player.title = message.title;
    if (typeof message.points === 'string') state.player.points = message.points.slice(0, 160);
    state.player.playerCount = message.playerCount;
    state.player.id = message.playerId || state.player.id;
    if (message.team) state.player.team = message.team;
    // A lobby `skin` field (sent by older hosts) is ignored: custom skins were removed.
    playerGameStart();
    if (message.media && Number.isFinite(message.media.bytes) && message.media.bytes > 0)
      state.player.media = { bytes: message.media.bytes, count: Number(message.media.count) || 0 };
    renderLivePlayer();
  }
  if (message.type === 'question') {
    if (message.redeem?.n === 1 && state.player.current?.index !== message.index)
      toast('Redemption round: another try at questions you missed. Right answers win back points.');
    state.player.status = 'live';
    state.player.paced = Boolean(message.paced);
    playerPacedArrived();
    if (message.left != null) message.endsAt = Date.now() + message.left;
    state.player.current = message;
    state.player.rules = message.rules || null; // streaks and power-ups (02c-game.js)
    state.player.hide = Boolean(message.hide); // reveal_answers: end
    state.player.armed = {};
    if (state.player.rules) {
      if (message.ps) state.player.ps = message.ps;
      else state.player.ps ||= newPlayState(state.player.rules);
    }
    state.player.answered = false;
    state.player.selected = null;
    useQuizAnimation(message.anim);
    const pre = Math.min(15000, Number(message.pre) || 0);
    if (pre > 0) {
      // The host's countdown: nothing about the question is shown until it reaches zero.
      runCountdown(
        '#livePlayerStage',
        pre,
        message.redeem
          ? `REDEMPTION ${message.redeem.n} / ${message.redeem.of}`
          : `QUESTION ${message.index + 1} / ${message.total}`,
        () => {
          if (state.player?.current === message && state.player.status === 'live' && !state.player.answered)
            renderLiveQuestion();
        }
      );
    } else renderLiveQuestion();
  }
  if (message.type === 'answer_ack') {
    if (state.player.status !== 'live') return; // the reveal may already be showing
    if (message.index !== undefined && message.index !== state.player.current?.index) return; // a late ack for an earlier question
    state.player.ackIndex = message.index ?? state.player.current?.index;
    state.player.answered = true;
    state.player.score = message.score ?? state.player.score;
    renderLiveAnswered();
  }
  if (message.type === 'me') {
    state.player.me = message;
    state.player.ps = { streak: message.streak, left: message.left, right: message.right, total: message.total };
    state.player.score = message.score ?? state.player.score;
  }
  if (message.type === 'review') {
    // reveal_answers: end: this player's answers and the right ones, in one or more parts.
    const player = state.player;
    if (!Array.isArray(message.items) || !Number.isInteger(message.total) || message.total < 1 || message.total > 1000)
      return;
    if (!player.review || player.review.total !== message.total) player.review = { total: message.total, items: [] };
    message.items.forEach(item => {
      if (item && Number.isInteger(item.i) && item.i >= 0 && item.i < message.total) player.review.items[item.i] = item;
    });
    if (player.status === 'finished') renderLiveFinished(true);
    return;
  }
  if (message.type === 'reveal') {
    state.player.status = 'review';
    state.player.reveal = message;
    const ownStanding = (message.scores || []).find(entry => entry.id === state.player.id);
    if (ownStanding) {
      state.player.score = ownStanding.score;
      state.player.rank = message.scores.findIndex(entry => entry.id === state.player.id) + 1;
    }
    stopPlayerTimer();
    renderLiveReveal();
  }
  if (message.type === 'finished') {
    state.player.status = 'finished';
    state.player.scores = message.scores || [];
    state.player.finalTeams = message.teams || null;
    state.player.waiting = Boolean(message.waiting);
    playerPacedArrived();
    const ownStanding = state.player.scores.find(entry => entry.id === state.player.id);
    if (ownStanding) state.player.score = ownStanding.score;
    stopPlayerTimer();
    renderLiveFinished();
  }
}

// Image chunks from the host. Players keep them in memory only and drop them when they leave the room.
function receiveImageChunk(chunk) {
  const player = state.player;
  if (!player || !MEDIA_ID.test(String(chunk.id)) || !Number.isInteger(chunk.i) || !Number.isInteger(chunk.n)) return;
  if (
    chunk.n < 1 ||
    chunk.n > 110 ||
    chunk.i < 0 ||
    chunk.i >= chunk.n ||
    typeof chunk.data !== 'string' ||
    chunk.data.length > 8000
  )
    return;
  const key = `live:${chunk.id}`;
  if (mediaCache.has(key) || mediaUrls.has(key)) return;
  player.parts ||= {};
  const slot = (player.parts[key] ||= { n: chunk.n, list: [], got: 0 });
  if (slot.n !== chunk.n || slot.list[chunk.i] !== undefined) return;
  slot.list[chunk.i] = chunk.data;
  slot.got += 1;
  if (slot.got < slot.n) return;
  delete player.parts[key];
  const data = slot.list.join('');
  if (!validImageData(data, MEDIA_EMBED_LIMIT)) return;
  mediaStored.add(key); // players never re-read it, so the base64 text can go once the blob: URL exists
  rememberMedia(key, data);
  (player.imageKeys ||= []).push(key);
  hydrateMedia($('#livePlayerStage'));
}

/* ---------- Direct download of the quiz pictures (peer to peer) ----------
   The player asks for it. The offer and answer are sealed and pass through the hub (small frames); the pictures then
   travel browser to browser over a WebRTC data channel. They are kept in memory only and dropped when the player leaves. */
function p2pCardHTML(player) {
  if (!player.media || player.p2p?.state === 'done') return '';
  return '<div class="p2p-card" data-p2p-card><p class="room-code-help" data-p2p-text></p><div class="progress-track" data-p2p-track><div class="progress-fill" data-p2p-bar style="width:0%"></div></div><button class="button button-secondary" data-p2p-download></button></div>';
}

function updateP2PUi() {
  const player = state.player;
  if (!player) return;
  const p2p = player.p2p || { state: 'idle' };
  const size = formatBytes(player.media?.bytes || 0);
  const big = (player.media?.bytes || 0) >= P2P_BIG_NOTICE;
  const text =
    {
      idle: `This quiz has pictures (${size}). Download them straight from the host: they do not go through the server.${big ? ' This is a large download and uses memory while it runs. On an older phone you can skip it and still play; pictures will show a note.' : ''}`,
      connecting: 'Connecting to the host…',
      waiting: `Waiting for a turn: you are number ${p2p.position || 1} in line.`,
      downloading: `Downloading ${formatBytes(p2p.got || 0)} of ${formatBytes(p2p.size || 0)}…`,
      failed: `${p2p.error || 'The download failed.'} You can still play; pictures will show a note.`,
    }[p2p.state] || '';
  const pct = p2p.state === 'downloading' && p2p.size ? Math.min(100, Math.round((p2p.got / p2p.size) * 100)) : 0;
  for (const card of $$('[data-p2p-card]')) {
    if (p2p.state === 'done') {
      card.remove();
      continue;
    }
    $('[data-p2p-text]', card).textContent = text;
    $('[data-p2p-track]', card).hidden = p2p.state !== 'downloading';
    $('[data-p2p-bar]', card).style.width = `${pct}%`;
    const button = $('[data-p2p-download]', card);
    button.hidden = !(p2p.state === 'idle' || p2p.state === 'failed');
    button.textContent = p2p.state === 'failed' ? 'Try again' : `Download quiz (${size})`;
  }
}

function playerP2PFail(player, message) {
  const p2p = player?.p2p;
  if (!p2p || p2p.state === 'done' || state.player !== player) return;
  window.clearTimeout(p2p.timer);
  try {
    p2p.pc?.close();
  } catch {
    /* already closed */
  }
  player.p2p = { state: 'failed', error: message };
  updateP2PUi();
}

async function playerP2PStart() {
  const player = state.player;
  if (!player?.media || ['connecting', 'waiting', 'downloading', 'done'].includes(player.p2p?.state)) return;
  if (!window.RTCPeerConnection) {
    player.p2p = { state: 'failed', error: 'This browser cannot download directly from the host.' };
    updateP2PUi();
    return;
  }
  const p2p = (player.p2p = { state: 'connecting', got: 0, size: 0, chunks: [] });
  updateP2PUi();
  try {
    const pc = new RTCPeerConnection({ iceServers: P2P_ICE });
    p2p.pc = pc;
    const channel = pc.createDataChannel('quiz');
    channel.binaryType = 'arraybuffer';
    channel.onmessage = event => playerP2PData(player, event.data, channel);
    channel.onclose = () => {
      if (player.p2p === p2p && p2p.state !== 'done') playerP2PFail(player, 'The direct connection closed.');
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed')
        playerP2PFail(player, 'Could not connect directly to the host. A strict network or firewall may block it.');
    };
    await pc.setLocalDescription(await pc.createOffer());
    await iceDone(pc);
    if (state.player !== player || player.p2p !== p2p) return;
    const frame = JSON.stringify(await seal(player.key, { type: 'p2p_offer', sdp: trimSdp(pc.localDescription.sdp) }));
    if (frame.length > 11500) throw new Error('The connection details were too large to send.');
    if (player.ws.readyState !== WebSocket.OPEN) throw new Error('Disconnected from the room.');
    player.ws.send(frame);
    p2p.timer = window.setTimeout(() => {
      if (p2p.state === 'connecting') playerP2PFail(player, 'The host did not answer. Try again.');
    }, 20000);
  } catch (error) {
    playerP2PFail(player, error.message || 'Could not start the download.');
  }
}

async function playerP2PAnswer(message) {
  const player = state.player;
  const p2p = player?.p2p;
  if (
    !p2p?.pc ||
    (p2p.state !== 'connecting' && p2p.state !== 'waiting') ||
    typeof message.sdp !== 'string' ||
    message.sdp.length > 9000
  )
    return;
  window.clearTimeout(p2p.timer);
  p2p.state = 'connecting';
  updateP2PUi();
  try {
    await p2p.pc.setRemoteDescription({ type: 'answer', sdp: message.sdp });
    p2p.timer = window.setTimeout(() => {
      if (p2p.state === 'connecting') playerP2PFail(player, 'Could not reach the host directly. Try again.');
    }, 25000);
  } catch {
    playerP2PFail(player, 'The host sent an answer this browser could not use.');
  }
}

function playerP2PData(player, data, channel) {
  const p2p = player.p2p;
  if (state.player !== player || !p2p || p2p.state === 'done') return;
  if (typeof data === 'string') {
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (
      message.type === 'start' &&
      p2p.state === 'connecting' &&
      Number.isInteger(message.size) &&
      message.size > 0 &&
      message.size <= QUIZ_MAX_BYTES + 65536
    ) {
      window.clearTimeout(p2p.timer);
      Object.assign(p2p, { state: 'downloading', size: message.size, got: 0, chunks: [] });
      updateP2PUi();
    } else if (message.type === 'end' && p2p.state === 'downloading') playerP2PFinish(player, channel);
    return;
  }
  if (p2p.state !== 'downloading') return;
  p2p.chunks.push(data);
  p2p.got += data.byteLength;
  if (p2p.got > p2p.size) {
    playerP2PFail(player, 'The host sent more data than announced.');
    return;
  }
  const now = Date.now();
  if (!p2p.shown || now - p2p.shown > 250) {
    p2p.shown = now;
    updateP2PUi();
  }
}

async function playerP2PFinish(player, channel) {
  const p2p = player.p2p;
  try {
    if (p2p.got !== p2p.size) throw new Error('The download was incomplete.');
    const blob = new Blob(p2p.chunks);
    p2p.chunks = [];
    const headLength = new DataView(await blob.slice(0, 4).arrayBuffer()).getUint32(0);
    if (headLength < 2 || headLength > 20000) throw new Error('bad header');
    const meta = JSON.parse(await blob.slice(4, 4 + headLength).text());
    if (!Array.isArray(meta.imgs) || meta.imgs.length > 50) throw new Error('bad header');
    let at = 4 + headLength;
    const found = [];
    for (const item of meta.imgs) {
      const av = /^(audio\/(mpeg|mp4|ogg|webm|wav|aac)|video\/(mp4|webm|ogg))$/.test(String(item.type));
      const valid =
        item &&
        MEDIA_ID.test(String(item.id)) &&
        (av || /^image\/(png|jpeg|webp|gif)$/.test(String(item.type))) &&
        Number.isInteger(item.bytes) &&
        item.bytes > 0 &&
        item.bytes <= (av ? MEDIA_AV_LIMIT : MEDIA_KEEP_LIMIT);
      if (!valid) throw new Error('bad image');
      found.push({
        key: `live:${item.id}`,
        part: blob.slice(at, at + item.bytes, item.type),
        kind: String(item.type).split('/')[0],
      });
      at += item.bytes;
    }
    if (at !== blob.size) throw new Error('bad size');
    for (const { key, part, kind } of found) {
      if (mediaUrls.has(key) || mediaCache.has(key)) continue;
      mediaUrls.set(key, URL.createObjectURL(part));
      mediaKinds.set(key, kind);
      (player.imageKeys ||= []).push(key);
    }
    channel.send('ok');
    p2p.state = 'done';
    window.clearTimeout(p2p.timer);
    window.setTimeout(() => {
      try {
        p2p.pc?.close();
      } catch {
        /* already closed */
      }
    }, 1500);
    updateP2PUi();
    hydrateMedia($('#livePlayerStage'));
  } catch {
    playerP2PFail(player, 'The downloaded pictures could not be used.');
  }
}

/* ---------- Direct link to the host for the game itself ----------
   Opened right after joining. While it is open, this player's answers and the host's replies skip the hub.
   If it cannot open or later drops, the player carries on through the hub without noticing, and the link is tried again in
   the background: after 3 s, then 10 s, 30 s and every 60 s, at most GAME_RETRY_MAX times in a room. */
const GAME_RETRY_DELAYS = [3000, 10000, 30000, 60000]; // wait before the next attempt; the last one repeats
const GAME_RETRY_MAX = 12; // attempts after the first in one room; each costs one of the 200 messages the Worker allows a player
const GAME_HEALTHY_MS = 30000; // a link that stayed open this long was working: its next drop starts again at the shortest wait
const GAME_OPEN_WAIT_MS = 12000; // an attempt that has not opened by then failed
const GAME_LOST_WAIT_MS = 5000; // a link that reports "disconnected" gets this long to recover before it counts as dropped
const ANSWER_ACK_WAIT_MS = 3000; // an answer sent on the link is acknowledged within moments

// Several events report the same drop (channel close, connection state, a timeout); the first one counts.
function playerGameStop(player, game) {
  window.clearTimeout(game.timer);
  window.clearTimeout(game.grace);
  try {
    game.pc?.close();
  } catch {
    /* already closed */
  }
  game.channel = null;
  if (player.game !== game) return;
  player.game = null;
  playerGameRetry(player);
}

function playerGameRetry(player) {
  const retry = player.gameRetry;
  if (!retry || state.player !== player || ['finished', 'error', 'disconnected'].includes(player.status)) return;
  if (retry.openedAt && Date.now() - retry.openedAt >= GAME_HEALTHY_MS) retry.tries = 0;
  retry.openedAt = 0;
  if (retry.attempts >= GAME_RETRY_MAX) return;
  const wait = GAME_RETRY_DELAYS[Math.min(retry.tries, GAME_RETRY_DELAYS.length - 1)];
  retry.tries += 1;
  retry.attempts += 1;
  window.clearTimeout(retry.timer);
  retry.timer = window.setTimeout(() => {
    retry.timer = 0;
    playerGameAttempt(player);
  }, wait);
}

// Called for every lobby message (they repeat whenever someone joins); only the first one starts the link.
function playerGameStart() {
  const player = state.player;
  if (!player || player.gameRetry) return;
  player.gameRetry = { tries: 0, attempts: 0, timer: 0, openedAt: 0, n: 0 };
  playerGameAttempt(player);
}

async function playerGameAttempt(player) {
  if (state.player !== player || player.game || !window.RTCPeerConnection || player.ws?.readyState !== WebSocket.OPEN)
    return;
  if (['finished', 'error', 'disconnected'].includes(player.status)) return;
  const retry = player.gameRetry;
  const game = (player.game = { pc: null, channel: null, timer: 0, grace: 0, n: (retry.n += 1) });
  try {
    const pc = new RTCPeerConnection({ iceServers: P2P_ICE });
    game.pc = pc;
    const channel = pc.createDataChannel('game');
    game.channel = channel;
    channel.onopen = () => {
      if (player.game === game) retry.openedAt = Date.now();
    };
    channel.onmessage = event => {
      if (state.player === player && player.game === game && typeof event.data === 'string')
        handlePlayerMessage(event.data);
    };
    channel.onclose = () => playerGameStop(player, game);
    pc.onconnectionstatechange = () => {
      window.clearTimeout(game.grace);
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') playerGameStop(player, game);
      else if (pc.connectionState === 'disconnected')
        game.grace = window.setTimeout(() => playerGameStop(player, game), GAME_LOST_WAIT_MS);
    };
    await pc.setLocalDescription(await pc.createOffer());
    await iceDone(pc);
    if (state.player !== player || player.game !== game || !game.channel) return;
    const frame = JSON.stringify(
      await seal(player.key, { type: 'game_offer', sdp: trimSdp(pc.localDescription.sdp), n: game.n })
    );
    if (player.game !== game) return;
    if (frame.length > 11500 || player.ws.readyState !== WebSocket.OPEN) throw new Error('hub only');
    player.ws.send(frame);
    game.timer = window.setTimeout(() => {
      if (channel.readyState !== 'open') playerGameStop(player, game);
    }, GAME_OPEN_WAIT_MS);
  } catch {
    playerGameStop(player, game);
  }
}

async function playerGameAnswer(message) {
  const game = state.player?.game;
  if (!game?.pc || !game.channel || typeof message.sdp !== 'string' || message.sdp.length > 9000) return;
  if (message.n !== undefined && message.n !== game.n) return; // the host's answer to an earlier attempt, arriving late
  try {
    await game.pc.setRemoteDescription({ type: 'answer', sdp: message.sdp });
  } catch {
    playerGameStop(state.player, game);
  }
}

// A link can die without telling anyone, and an answer sent into it is lost. The host acknowledges every answer it records,
// so if no acknowledgement comes the answer is sent again through the hub (the host accepts one answer per player per
// question, so a repeat is harmless) and the link is treated as dropped.
function playerWatchAnswer(player, body) {
  window.clearTimeout(player.ackTimer);
  player.ackTimer = window.setTimeout(() => {
    if (
      state.player !== player ||
      player.status !== 'live' ||
      player.current?.index !== body.index ||
      player.ackIndex === body.index
    )
      return;
    if (player.ws?.readyState === WebSocket.OPEN) {
      seal(player.key, body)
        .then(sealed => {
          if (state.player === player && player.ws.readyState === WebSocket.OPEN)
            player.ws.send(JSON.stringify(sealed));
        })
        .catch(() => {});
    }
    if (player.game) playerGameStop(player, player.game);
  }, ANSWER_ACK_WAIT_MS);
}

function renderLivePlayer() {
  const player = state.player;
  if (!player) return;
  if (player.status === 'claim' && player.claim) {
    const c = player.claim;
    $('#livePlayerStage').innerHTML = `<form class="play-card claim-card" id="claimForm">
      <h2>Sign in to play</h2>${player.title ? `<p translate="no"><strong>${escapeHTML(player.title)}</strong></p>` : ''}
      <p class="muted"><span>Your teacher is using a class list. Pick your name and type the code from your slip.</span>${c.className ? ` <strong translate="no">${escapeHTML(c.className)}</strong>` : ''}</p>
      <label class="field" for="claimSid">Your name</label>
      <select id="claimSid" required><option value="">Choose your name</option>${c.students.map(s => `<option value="${escapeHTML(s.i)}"${s.i === c.sid ? ' selected' : ''}>${escapeHTML(s.n)}${s.taken ? ' ✓' : ''}</option>`).join('')}</select>
      ${c.students.some(s => s.taken) ? '<p class="muted small">✓ = already in the game. Signing in again moves that student to this device.</p>' : ''}
      <label class="field" for="claimCode">Your code</label>
      <input id="claimCode" maxlength="6" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="6 letters and numbers" required>
      ${c.error ? `<p class="share-error" role="alert">${escapeHTML(c.error)}</p>` : ''}
      <div class="actions"><button class="button button-primary" type="submit"${c.busy ? ' disabled' : ''}>Join the game</button><button class="button" type="button" id="leaveLiveButton">Leave</button></div>
    </form>`;
    $('#leaveLiveButton').addEventListener('click', leaveLiveRoom);
    (c.error ? $('#claimCode') : $('#claimSid'))?.focus();
    $('#claimForm').addEventListener('submit', event => {
      event.preventDefault();
      const sid = $('#claimSid').value;
      const code = $('#claimCode').value.trim().toUpperCase();
      c.sid = sid; // kept when the form is drawn again after a wrong code
      if (!sid) {
        c.error = 'Choose your name.';
        renderLivePlayer();
        return;
      }
      if (!/^[A-Z0-9]{6}$/.test(code)) {
        c.error = 'The code has 6 letters and numbers.';
        renderLivePlayer();
        return;
      }
      c.error = '';
      c.busy = true;
      if (!playerSendBody(player, { type: 'claim', sid, code })) c.busy = false;
      renderLivePlayer();
    });
    return;
  }
  if (player.status === 'connecting' || player.status === 'waiting') {
    $('#livePlayerStage').innerHTML =
      `<div class="play-card result-hero"><div class="result-score">⌁</div><h2>${player.status === 'connecting' ? 'Connecting…' : 'You are in!'}</h2><p>${escapeHTML(player.title || 'Waiting for the host to start the quiz.')}</p>${player.team ? `<p><strong>${escapeHTML(player.team.name)}</strong></p>` : ''}${player.points ? `<p class="points-rule">Points: ${escapeHTML(player.points)}</p>` : ''}<div class="result-stats"><div class="result-stat"><strong>${escapeHTML(player.code)}</strong><span>Room code</span></div><div class="result-stat"><strong>${Number(player.playerCount || 1)}</strong><span>Players joined</span></div></div><p>Keep this page open. The first question will appear here.</p>${p2pCardHTML(player)}</div>`;
  } else if (player.status === 'disconnected') {
    $('#livePlayerStage').innerHTML =
      '<div class="play-card result-hero"><div class="result-score">!</div><h2>Connection lost</h2><p>Your connection to the host was closed.</p><button class="button button-secondary" id="leaveLiveButton">Return to dashboard</button></div>';
    $('#leaveLiveButton').addEventListener('click', leaveLiveRoom);
  } else if (player.status === 'error') {
    $('#livePlayerStage').innerHTML =
      `<div class="play-card result-hero"><div class="result-score">!</div><h2>Could not join</h2><p>${escapeHTML(player.error || 'Room unavailable.')}</p><button class="button button-secondary" id="leaveLiveButton">Return to dashboard</button></div>`;
    $('#leaveLiveButton').addEventListener('click', leaveLiveRoom);
  }
  updateP2PUi();
}

function renderLiveQuestion() {
  stopPlayerTimer();
  const player = state.player;
  const question = player.current;
  if (!question) return;
  $('#livePlayerStage').innerHTML = `<div class="play-card">
    <div class="play-progress-row"><span>${question.redeem ? `REDEMPTION ${Number(question.redeem.n)} / ${Number(question.redeem.of)}` : `QUESTION ${question.index + 1} / ${question.total}`}</span><span>${player.team ? `${escapeHTML(player.team.name.toUpperCase())} · ` : ''}LIVE ROOM · ${escapeHTML(player.name)}</span></div>
    <div class="progress-track"><div class="progress-fill" style="width:${((question.index + 1) / question.total) * 100}%"></div></div>
    ${gameUsed(player.rules) ? gameHeadHTML(player.rules, player.ps, player.score) : ''}
    ${livePassageHTML(player)}
    <h2 class="play-question">${richText(question.prompt)}</h2>
    ${question.image && MEDIA_ID.test(String(question.image.id)) ? mediaHTML({ id: `live:${question.image.id}`, alt: question.image.alt }, question.image.relay ? 'Loading image…' : question.image.p2p ? 'Download the quiz pictures to see this image.' : 'This image is shown on the host\u2019s screen.') + (question.image.p2p ? p2pCardHTML(player) : '') : ''}
    ${question.multi ? '<div class="multi-hint" id="multiHint">Select all that apply</div>' : ''}
    ${isSpecial(question) ? qkInputHTML(question, 'live') : question.kind === 'text' ? typedInputHTML('liveTyped') : `<div class="play-options${question.options.length > 6 ? ' dense' : ''}">${question.options.map((option, index) => `<button class="play-option" data-live-option="${index}"${question.multi ? ' aria-pressed="false"' : ''}><span class="option-letter">${String.fromCharCode(65 + index)}</span><span class="play-option-copy">${richText(option)}</span></button>`).join('')}</div>`}
    ${gameSlotsHTML(player.rules)}<div id="liveFeedback"></div><div class="play-bottom"><span class="timer-chip" id="liveTimer">${question.seconds ? `◷ ${question.seconds}s remaining` : '∞ No time limit'}</span><button class="button button-primary" id="liveSubmitButton" disabled>Submit answer</button></div>
  </div>`;
  $$('[data-live-option]').forEach(button =>
    button.addEventListener('click', () => {
      if (player.answered) return;
      const index = Number(button.dataset.liveOption);
      if (question.multi) {
        // Several correct answers: taps toggle options; selected is a sorted list, or null when nothing is picked.
        const picked = new Set(choiceList(player.selected));
        if (picked.has(index)) picked.delete(index);
        else picked.add(index);
        player.selected = picked.size ? [...picked].sort((a, b) => a - b) : null;
        const hint = $('#multiHint');
        if (hint)
          hint.textContent = player.selected
            ? `${player.selected.length} selected · select all that apply`
            : 'Select all that apply';
      } else player.selected = index;
      const picks = choiceList(player.selected);
      $$('[data-live-option]').forEach(item => {
        const on = picks.includes(Number(item.dataset.liveOption));
        item.classList.toggle('selected', on);
        if (question.multi) item.setAttribute('aria-pressed', String(on));
      });
      $('#liveSubmitButton').disabled = player.selected === null;
    })
  );
  $('#liveSubmitButton').addEventListener('click', sendLiveAnswer);
  if (isSpecial(question))
    qkMount(
      $('#livePlayerStage'),
      question,
      choice => {
        player.selected = choice;
        $('#liveSubmitButton').disabled = choice === null;
      },
      () => player.answered
    );
  const typedBox = $('#liveTyped');
  if (typedBox) {
    typedBox.addEventListener('input', () => {
      if (player.answered) return;
      player.selected = typedBox.value.trim() ? typedBox.value : null;
      $('#liveSubmitButton').disabled = player.selected === null;
    });
    typedBox.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        sendLiveAnswer();
      }
    });
    typedBox.focus({ preventScroll: true });
  }
  if (gameUsed(player.rules))
    mountGameControls(player.rules, player.ps, player.armed, question.seconds > 0, () => player.answered, true);
  hydrateMedia($('#livePlayerStage'));
  updateP2PUi();
  if (question.seconds > 0 && question.endsAt) {
    const timer = $('#liveTimer');
    tickSeconds(state, 'playerTimer', question.endsAt, seconds => {
      if (state.player !== player || player.current !== question) return false;
      if (timer?.isConnected) {
        timer.textContent = `◷ ${seconds}s remaining`;
        timer.classList.toggle('warning', seconds <= 5);
      }
      if (seconds <= 0) return false;
    });
  }
}

function sendLiveAnswer() {
  const player = state.player;
  if (!player || player.answered || player.selected === null) return;
  const body = {
    type: 'answer',
    index: player.current?.index,
    optionIndex: player.selected,
    ...(gameUsed(player.rules) ? { pu: armedList(player.armed) } : {}),
  };
  const channel = player.game?.channel;
  let sentDirect = false;
  if (channel?.readyState === 'open') {
    try {
      channel.send(JSON.stringify(body));
      sentDirect = true;
      playerWatchAnswer(player, body);
    } catch {
      /* use the hub */
    }
  }
  if (!sentDirect) {
    if (player.ws.readyState !== WebSocket.OPEN) return toast('Disconnected from the room.', 'error');
    seal(player.key, body).then(sealed => player.ws.send(JSON.stringify(sealed)));
  }
  player.answered = true;
  renderLiveAnswered();
}

function renderLiveAnswered() {
  stopPlayerTimer();
  const player = state.player;
  const question = player.current;
  if (!question) return;
  $('#livePlayerStage').innerHTML =
    `<div class="play-card result-hero"><div class="result-score">✓</div><h2>Answer submitted</h2><p>${player.hide ? 'Your answer is saved. Right and wrong answers are shown at the end.' : player.paced ? 'Checking your answer…' : 'Your answer is locked in. Wait for the host to reveal the result.'}</p><div class="result-stats"><div class="result-stat"><strong>${question.index + 1}/${question.total}</strong><span>Question</span></div><div class="result-stat"><strong>${player.hide ? '—' : player.score.toLocaleString()}</strong><span>${player.hide ? 'Score shown at the end' : 'Current score'}</span></div></div></div>`;
}

function renderLiveReveal() {
  const player = state.player;
  const reveal = player.reveal;
  if (!reveal) return;
  if (reveal.hidden) {
    $('#livePlayerStage').innerHTML =
      `<div class="play-card result-hero"><div class="result-score">${ico('check')}</div><h2>Answers saved</h2><p class="saved-note">Right and wrong answers are shown when the quiz ends.</p><p id="liveNextNote">${reveal.last ? 'The results are coming up…' : 'Next question is coming up…'}</p></div>`;
    const wait = Number(reveal.nextIn) || 0;
    const note = $('#liveNextNote');
    if (wait > 0 && note)
      tickSeconds(state, 'playerTimer', Date.now() + wait, seconds => {
        if (!note.isConnected || state.player?.reveal !== reveal) return false;
        note.textContent = `${reveal.last ? 'Final results' : 'Next question'} in ${seconds}s`;
        if (seconds <= 0) return false;
      });
    return;
  }
  const answer = reveal.kind
    ? reveal.answer || ''
    : Array.isArray(reveal.accepted)
      ? reveal.accepted.join(' / ') || 'Correct answer'
      : (reveal.correctIndexes || [reveal.correctIndex])
          .map(index => reveal.options?.[index])
          .filter(Boolean)
          .join(', ') || 'Correct answer';
  if (!reveal.kept && typeof mistakesFromReveal === 'function') {
    reveal.kept = true;
    mistakesFromReveal(player.title || 'Live quiz', reveal, player.selected);
  } // "My mistakes"
  const me = gameUsed(player.rules) && player.me?.index === reveal.index ? player.me : null;
  if (me) sqResultSound(Boolean(me.ok), me.streak || 0);
  if (me && afterMode(player.rules) === 'quick') {
    // Quick: the marked question screen for the host's pause (no bar when the teacher moves on by hand); the host sends the next question.
    const waitMs = Number(reveal.nextIn) || 0;
    const view = liveReviewView(player, reveal, me, me.score, me.place, me.of, '', null);
    view.ms = waitMs;
    $('#livePlayerStage').innerHTML = answerQuickHTML(view);
    stopPlayerTimer();
    if (waitMs > 0) state.playerTimer = runQuickBar(() => {}, waitMs);
    return;
  }
  $('#livePlayerStage').innerHTML = me
    ? answerReviewHTML(
        liveReviewView(
          player,
          reveal,
          me,
          me.score,
          me.place,
          me.of,
          reveal.teams?.length
            ? `<div class="board-text">${boardTextHTML(reveal.teams, player.team ? `team-${player.team.index}` : null, 6)}</div>`
            : `<div class="board-text">${boardTextHTML(reveal.scores || [], player.id, 5)}</div>`,
          null
        )
      )
    : `<div class="play-card result-hero"><div class="result-score">${reveal.kind ? ico('check') : escapeHTML(answer.slice(0, 1))}</div><h2>${reveal.unscored ? 'Answers collected' : 'Answer revealed'}</h2>${answer ? `<p>${reveal.unscored ? 'A good answer' : 'The correct answer was'} <strong>${richText(answer)}</strong>.</p>` : ''}${reveal.explanation ? `<p>${richText(reveal.explanation)}</p>` : ''}${reveal.teams?.length ? `<p><strong>${Number(player.score).toLocaleString()} points</strong> for you</p><div class="board-text">${boardTextHTML(reveal.teams, player.team ? `team-${player.team.index}` : null, 6)}</div>` : `<div class="board-text">${boardTextHTML(reveal.scores || [], player.id, 5)}</div>`}<p id="liveNextNote">Next question is coming up…</p></div>`;
  const nextIn = Number(reveal.nextIn) || 0;
  if (nextIn > 0) {
    const note = $('#liveNextNote');
    if (note) {
      tickSeconds(state, 'playerTimer', Date.now() + nextIn, seconds => {
        if (!note.isConnected || state.player?.reveal !== reveal) return false;
        note.textContent = `${reveal.last ? 'Final results' : 'Next question'} in ${seconds}s`;
        if (seconds <= 0) return false;
      });
    }
  }
}

// Data for answerReviewHTML (02c-game.js): `f` is the reveal or the paced feedback, `r` the scoreAnswer result, `next` the button (null = the host moves on).
function liveReviewView(player, f, r, score, place, of, extra, next) {
  return {
    who: `LIVE ROOM · ${player.name}`,
    qn: (f.index ?? player.current?.index ?? 0) + 1,
    total: f.total ?? player.current?.total ?? 1,
    prompt: f.prompt ?? player.current?.prompt ?? '',
    options: f.options || [],
    accepted: Array.isArray(f.accepted) ? f.accepted : undefined,
    correctIndex: f.correctIndex,
    correct: f.correctIndexes || [f.correctIndex],
    picked: f.picked ?? player.selected,
    answered: r.answered,
    explanation: f.explanation,
    kind: f.kind && f.kind !== 'text' ? f.kind : undefined,
    answerLine: f.answer,
    q: player.current,
    r,
    game: player.rules,
    score,
    place,
    of,
    extra,
    next,
    note: 'Next question is coming up…',
  };
}

// "Your team came 1st": the phone says where the player's own team finished.
function playerTeamPlaceHTML(player) {
  const at = player.finalTeams.findIndex(row => row.id === `team-${player.team.index}`);
  if (at < 0) return '';
  const place = player.finalTeams.filter(row => row.score > player.finalTeams[at].score).length + 1;
  return `<p class="team-place team-${player.team.index}">${place === 1 ? `${ico('star', 'ico-s')} Your team won!` : `Your team came ${ordinal(place)}.`} <span class="muted">(${escapeHTML(player.team.name)})</span></p>`;
}

function renderLiveFinished(again = false) {
  if (!again) sqSound('finish');
  const player = state.player;
  const scores = player.scores || [];
  const rank = scores.findIndex(entry => entry.id === player.id) + 1;
  $('#livePlayerStage').innerHTML =
    `<div class="play-card result-hero"><div class="result-score">${rank ? `#${rank}` : '✓'}</div><h2>Quiz complete!</h2><p>${escapeHTML(player.title || 'Thanks for playing.')}</p><div class="result-stats"><div class="result-stat"><strong>${player.score.toLocaleString()}</strong><span>Your points</span></div><div class="result-stat"><strong>${scores.length}</strong><span>Players</span></div></div>${player.finalTeams?.length && player.team ? playerTeamPlaceHTML(player) : ''}${player.finalTeams?.length ? `<div class="board-text">${boardTextHTML(player.finalTeams, player.team ? `team-${player.team.index}` : null, 6)}</div>` : ''}<div class="board-text">${boardTextHTML(scores, player.id, 5)}</div>${player.waiting ? '<p>Other players are still playing. This page updates when the host finishes the quiz.</p>' : ''}${player.review?.items.filter(Boolean).length ? answerReviewListHTML(player.review.items.filter(Boolean)) : player.hide ? '<p class="saved-note">Your answers are on their way…</p>' : ''}<button class="button button-primary" id="leaveLiveButton">Back to dashboard</button></div>`;
  $('#leaveLiveButton').addEventListener('click', leaveLiveRoom);
}

function stopPlayerTimer() {
  if (state.playerTimer) window.clearTimeout(state.playerTimer);
  state.playerTimer = null;
}

function leaveLiveRoom() {
  keepAwake(false);
  stopPlayerTimer();
  if (state.player?.ws && state.player.ws.readyState < WebSocket.CLOSING) state.player.ws.close();
  window.clearTimeout(state.player?.p2p?.timer);
  window.clearTimeout(state.player?.game?.timer);
  window.clearTimeout(state.player?.game?.grace);
  window.clearTimeout(state.player?.gameRetry?.timer);
  window.clearTimeout(state.player?.ackTimer);
  window.clearTimeout(state.player?.reconnectTimer);
  try {
    state.player?.game?.pc?.close();
  } catch {
    /* already closed */
  }
  try {
    state.player?.p2p?.pc?.close();
  } catch {
    /* already closed */
  }
  (state.player?.imageKeys || []).forEach(dropMedia);
  state.player = null;
  setView('dashboard');
}
