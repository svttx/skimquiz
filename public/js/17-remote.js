/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
/* The teacher's phone as a remote for a live room (the host side is in 07-live-host.js).
   Opened from the remote link the host screen shows: /#remote=CODE.KEY.SECRET. The phone joins the room under a reserved name,
   proves the secret in the sealed channel, then shows the room's state and big Start / Next buttons. */

const REMOTE_JOIN_NAME = '⚙ Remote';

async function openRemote(code, keyText, secret) {
  closeRemote();
  let key = null;
  let proof = '';
  if (keyText) {
    if (!globalThis.crypto?.subtle) {
      toast('This browser disables encryption on plain http. Open the https remote link instead.', 'error');
      return;
    }
    key = await importKey(keyText);
    proof = await joinProof(keyText);
  }
  state.remote = {
    code,
    key,
    proof,
    secret,
    ws: null,
    id: '',
    rkey: '',
    status: 'connecting',
    room: null,
    tries: 0,
    q: Promise.resolve(),
  };
  setView('remote');
  renderRemote();
  remoteConnect(state.remote);
}

function remoteConnect(remote) {
  if (state.remote !== remote) return;
  const params = { role: 'player', name: REMOTE_JOIN_NAME };
  if (remote.id && remote.rkey) {
    params.pid = remote.id;
    params.rkey = remote.rkey;
  }
  if (remote.proof) params.jp = remote.proof;
  const ws = new WebSocket(getWebSocketUrl(getApiBase(), `/room/${encodeURIComponent(remote.code)}`, params));
  remote.ws = ws;
  ws.addEventListener('message', event => {
    if (state.remote !== remote || remote.ws !== ws) return;
    let frame;
    try {
      frame = JSON.parse(event.data);
    } catch {
      return;
    }
    if (frame.t === 'hello') {
      remote.id = frame.id;
      if (frame.rkey) remote.rkey = frame.rkey;
      remote.tries = 0;
      remoteSend(remote, { type: 'remote_hello', s: remote.secret });
      keepAwake(true);
    } else if (frame.t === 'denied') {
      remote.status = 'error';
      remote.error =
        frame.why === 'locked'
          ? 'The room is locked. Unlock it on the class screen, then open the remote link again.'
          : frame.why === 'full'
            ? 'The room is full.'
            : 'This remote link does not work. Open it again from the class screen.';
      renderRemote();
    } else if (frame.t === 'hostoff') {
      remote.hostAway = true;
      renderRemote();
    } else if (frame.t === 'hoston') {
      remote.hostAway = false;
      renderRemote();
    } else if (frame.t === 'h') {
      remote.q = remote.q
        .then(() => unseal(remote.key, frame.d))
        .then(data => {
          if (state.remote !== remote || data?.type !== 'remote_state') return;
          remote.room = data;
          remote.status = 'ready';
          renderRemote();
        })
        .catch(() => {});
    }
  });
  ws.addEventListener('close', () => {
    if (state.remote !== remote || remote.ws !== ws || remote.status === 'error') return;
    if (!remote.id) {
      remote.status = 'error';
      remote.error = 'No live room with that code. The quiz may have ended.';
      renderRemote();
      return;
    }
    if (remote.tries < 8) {
      remote.tries += 1;
      remote.status = 'reconnecting';
      renderRemote();
      remote.timer = window.setTimeout(() => remoteConnect(remote), Math.min(10000, 1500 * remote.tries));
      return;
    }
    remote.status = 'error';
    remote.error = 'Lost the connection to the room.';
    renderRemote();
  });
}

function remoteSend(remote, body) {
  remote.q = remote.q
    .then(async () => {
      const sealed = await seal(remote.key, body);
      if (remote.ws?.readyState === WebSocket.OPEN) remote.ws.send(JSON.stringify(sealed)); // same frame as a player's answer
    })
    .catch(() => {});
}

function closeRemote() {
  const remote = state.remote;
  if (!remote) return;
  window.clearTimeout(remote.timer);
  try {
    remote.ws?.close();
  } catch {
    /* already closed */
  }
  state.remote = null;
  keepAwake(false);
}

function renderRemote() {
  const stage = $('#remoteStage');
  const remote = state.remote;
  if (!stage || !remote) return;
  if (remote.status === 'error') {
    stage.innerHTML = `<div class="panel remote-card"><h2>Remote</h2><p>${escapeHTML(remote.error || 'Something went wrong.')}</p></div>`;
    return;
  }
  const r = remote.room;
  if (!r) {
    stage.innerHTML = `<div class="panel remote-card"><h2>Remote</h2><p class="muted">${remote.status === 'reconnecting' ? 'Reconnecting…' : 'Connecting to the class screen…'}</p></div>`;
    return;
  }
  const statusText =
    {
      waiting: `${r.players} player${r.players === 1 ? '' : 's'} joined`,
      live: r.answered != null ? `${r.answered} of ${r.players} answered` : 'Question in progress',
      review: 'Showing the answer',
      paced: 'Students play at their own pace',
      finished: 'Quiz finished',
    }[r.status] || '';
  const step = r.index >= 0 && r.total ? `${r.lesson ? 'Slide' : 'Question'} ${r.index + 1} of ${r.total}` : '';
  const main = r.can.start
    ? '<button class="button button-primary remote-big" type="button" data-rc="start">Start quiz</button>'
    : r.can.next
      ? `<button class="button button-primary remote-big" type="button" data-rc="next">${escapeHTML(r.status === 'live' ? 'Show the answer' : r.index + 1 >= r.total ? 'Show results' : 'Next question')}</button>`
      : r.can.finish
        ? '<button class="button button-primary remote-big" type="button" data-rc="finish">Finish for everyone</button>'
        : '';
  stage.innerHTML = `<div class="panel remote-card">
    ${remote.hostAway ? '<p class="remote-warn">The class screen lost its connection. Buttons work again when it is back.</p>' : ''}${remote.status === 'reconnecting' ? '<p class="remote-warn">Reconnecting…</p>' : ''}
    <p class="muted small" translate="no">${escapeHTML(r.title)} · ${escapeHTML(r.code)}</p>
    <h2>${escapeHTML(statusText)}</h2>${step ? `<p class="muted">${escapeHTML(step)}</p>` : ''}
    ${r.prompt ? `<div class="remote-q"><p class="remote-prompt" translate="no">${richText(r.prompt)}</p>${r.answer ? `<p class="remote-answer"><span class="muted">Answer:</span> <strong translate="no">${richText(r.answer)}</strong></p>` : ''}</div>` : ''}
    ${main}
    ${r.waiting?.length && r.waiting.length <= 30 ? `<details class="remote-waiting"><summary>Still answering (${r.waiting.length})</summary><p translate="no">${r.waiting.map(escapeHTML).join(', ')}</p></details>` : ''}
    ${r.top?.length && r.status !== 'waiting' ? `<ol class="remote-top" translate="no">${r.top.map(row => `<li><span>${escapeHTML(row.n)}</span><strong>${Number(row.s).toLocaleString()}</strong></li>`).join('')}</ol>` : ''}
    <div class="remote-row">
      <button class="small-button" type="button" data-rc="code" aria-pressed="${r.showCode}">${r.showCode ? 'Hide' : 'Show'} the join code</button>
      ${r.status !== 'waiting' ? `<button class="small-button" type="button" data-rc="lb" aria-pressed="${r.lbHidden}">${r.lbHidden ? 'Show' : 'Hide'} the leaderboard</button>` : ''}
      <button class="small-button" type="button" data-rc="lock" aria-pressed="${r.locked}">${r.locked ? 'Unlock the room' : 'Lock the room'}</button>
    </div>
  </div>`;
}

document.addEventListener('click', event => {
  const button = event.target.closest('[data-rc]');
  if (!button || !state.remote || state.view !== 'remote') return;
  button.disabled = true;
  if (navigator.vibrate) navigator.vibrate(15);
  remoteSend(state.remote, { type: 'remote_cmd', cmd: button.dataset.rc });
});
