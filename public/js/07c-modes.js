/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* Live room modes: teams and student-paced play. Both are decided by the host when the room opens (#roomPacing, #roomTeams)
   and run entirely in the host's browser, like the rest of the game; the hub still only relays sealed messages (plus the nickname + points leaderboard it keeps).

   Teams: a joining player is put in the smallest team. A team's score is the average of its members' scores, so a team with
   more players has no edge. Team boards use the same plain "1st Name 1,200" lines as the player board (boardTextHTML).

   Student-paced: no shared clock. Each player has their own question index (`player.qi`). The host sends that player a question,
   the player answers, the host replies with `paced_feedback` for that player only, and the player presses Next (`next`). The
   timer, if the quiz has one, is per player and measured on the host (`player.qStart`). The answer key stays on the host.
   Every host reply can be sent again: a repeated answer or `next` just gets the stored feedback or question back. */

const TEAM_NAMES = ['Red', 'Blue', 'Green', 'Gold', 'Purple', 'Orange'];
const PACED_GRACE_MS = 1500; // extra time before the host closes a player's timed question (network delay)

// --- host: options and teams ---
function readRoomOptions(lesson) {
  if (lesson) return { paced: false, teams: 0, roster: null };
  return {
    paced: $('#roomPacing')?.value === 'student',
    teams: Math.min(TEAM_NAMES.length, Math.max(0, Number($('#roomTeams')?.value) || 0)),
    roster: readRoomRoster(),
  };
}

/* ---------- Class list in a live room ----------
   The class (names and codes) stays in the teacher's browser. A player who joins is held back until they pick their name and type
   their code; the check happens here in the host's browser, through sealed messages, so the hub never sees a name list or a code.
   A code that matches a student already in the game moves that student to the new device (their points stay). */
const CLAIM_TRIES = 8;
function readRoomRoster() {
  const id = $('#roomClass')?.value;
  if (!id) return null;
  let classes = [];
  try {
    classes = JSON.parse(localStorage.getItem('skimquiz-classes') || '[]');
  } catch {
    classes = [];
  }
  const klass = (Array.isArray(classes) ? classes : []).find(c => c?.id === id);
  return klass
    ? {
        name: klass.name,
        students: klass.students.map(s => ({ id: s.id, name: s.name, code: String(s.code).toUpperCase() })),
      }
    : null;
}
const rosterList = host =>
  host.roster.students.map(s => ({ i: s.id, n: s.name, taken: host.players.some(p => p.sid === s.id) }));

function hostClaim(host, id, sid, code) {
  const pending = host.pending?.get(id);
  if (!pending) return false;
  pending.tries = (pending.tries || 0) + 1;
  if (pending.tries > CLAIM_TRIES) {
    hostSend({ type: 'claim_bad', why: 'Too many wrong codes. Ask your teacher.' }, id);
    return false;
  }
  const student = host.roster.students.find(s => s.id === sid);
  if (
    !student ||
    String(code || '')
      .trim()
      .toUpperCase() !== student.code
  ) {
    hostSend({ type: 'claim_bad', why: 'That code does not match the name. Check the code on your slip.' }, id);
    return false;
  }
  host.pending.delete(id);
  const earlier = host.players.find(p => p.sid === sid);
  if (earlier) {
    // Same student on a new device: their row moves to the new connection.
    if (host.answers[earlier.id] && !host.answers[id]) host.answers[id] = host.answers[earlier.id];
    earlier.id = id;
  } else host.players.push({ id, sid, name: student.name, score: 0, answered: false, results: [] });
  host.boardDirty = true;
  hostAdmit(host, id);
  return true;
}

const hostModeNote = host =>
  host.paced || host.teams || gameRoomNote(host.rules) || pointsRuleText(host.rules)
    ? `<p class="room-code-help">${[host.paced ? 'Student-paced: each player moves at their own speed' : '', host.teams ? `${host.teams} teams` : '', gameRoomNote(host.rules) ? `Power-ups: ${gameRoomNote(host.rules)}` : '', pointsRuleText(host.rules) ? `Points: ${pointsRuleText(host.rules)}` : ''].filter(Boolean).join(' · ')}</p>`
    : '';

function hostTeamAssign(host, player) {
  if (!host.teams || player.team != null) return;
  const sizes = Array.from(
    { length: host.teams },
    (_, index) => host.players.filter(item => item.team === index).length
  );
  player.team = sizes.indexOf(Math.min(...sizes));
}

const hostTeamInfo = (host, id) => {
  const player = host.players.find(item => item.id === id);
  return host.teams && player && player.team != null
    ? { index: player.team, name: `${TEAM_NAMES[player.team]} team` }
    : null;
};

// Teams with at least one player, best first. Same shape as hostBoard rows so boardTextHTML can draw them.
function hostTeamBoard(host) {
  if (!host.teams) return null;
  const rows = [];
  for (let index = 0; index < host.teams; index += 1) {
    const members = host.players.filter(player => player.team === index);
    if (members.length)
      rows.push({
        id: `team-${index}`,
        name: `${TEAM_NAMES[index]} team (${members.length})`,
        score: Math.round(members.reduce((sum, player) => sum + player.score, 0) / members.length),
      });
  }
  return rows.sort((a, b) => b.score - a.score);
}

function hostTeamsHTML(host) {
  if (host.revealEnd && host.status !== 'finished') return '';
  const teams = hostTeamBoard(host);
  return teams?.length
    ? `<div class="player-list"><div class="player-list-head"><span>TEAMS</span><span>average score</span></div>${boardTextHTML(teams, null, 6)}</div>`
    : '';
}

// --- host: student-paced engine (also powers live Mastery mode: 5 at a time, missed questions return 2 cards later until mastered) ---
function masteryInitPlayer(host, player) {
  const total = host.quiz.questions.length;
  const first = [];
  for (let i = 0; i < Math.min(5, total); i += 1) first.push(i);
  player.mastery = { queue: first, nextChunk: first.length, mastered: 0, need: {}, hits: {} };
  player.qIdx = player.mastery.queue.shift();
}
const pacedQIdx = (host, player) => (host.masteryMode || player.redeem?.on ? player.qIdx : player.qi);

/* ---------- Redemption questions in student-paced rooms ----------
   When a player reaches the end, they get another try at a few questions they missed (same count as solo play: 1, plus 1 per 15
   questions, 3 at most). A right answer adds the question's points; nothing is taken away and the question statistics keep the
   first try. Host-paced rooms move everyone together, so they have no redemption round. */
function pacedStartRedemption(host, player) {
  if (!host.redemption || player.redeem || host.masteryMode) return false;
  const total = host.quiz.questions.length;
  const log = host.log[player.id] || [];
  const missed = host.quiz.questions
    .map((question, index) => (choiceOk(question, log[index] ?? null) ? -1 : index))
    .filter(index => index >= 0);
  if (!missed.length) return false;
  const queue = shuffleArray(missed)
    .slice(0, Math.min(3, 1 + Math.floor(total / 15)))
    .sort((a, b) => a - b);
  player.redeem = { on: true, queue, count: queue.length, won: 0, points: 0 };
  player.qIdx = player.redeem.queue.shift();
  pacedSendQuestion(host, player, false);
  return true;
}

function pacedStart(host) {
  window.clearTimeout(host.timer);
  Object.assign(host, { status: 'paced', questionIndex: 0, currentPrompt: '', currentImage: null });
  host.players.forEach(player => {
    player.qi = 0;
    player.done = false;
    if (host.masteryMode) masteryInitPlayer(host, player);
  });
  host.players.forEach(player => pacedSendQuestion(host, player, false));
  renderHostPanel();
}

function pacedJoin(host, id) {
  const player = host.players.find(item => item.id === id);
  if (!player) return;
  if (player.qi == null) {
    player.qi = 0;
    if (host.masteryMode) masteryInitPlayer(host, player);
  }
  if (player.done) {
    player.reviewSent = false;
    hostSendReview(host, player);
    hostSend(pacedFinishedMessage(host, true), id);
  } else if (player.fb)
    hostSend(player.fb, id); // reconnected while looking at feedback: show it again
  else pacedSendQuestion(host, player, player.qStart != null);
}

function pacedSendQuestion(host, player, resend) {
  const qIdx = pacedQIdx(host, player);
  const question = host.quiz.questions[qIdx];
  if (!question) return;
  const seconds = host.quiz.secondsPerQuestion;
  if (!resend) {
    window.clearTimeout(player.qTimer);
    player.fb = null;
    player.qStart = Date.now();
    if (seconds)
      player.qTimer = window.setTimeout(
        () => {
          if (pacedResolve(host, player, player.qi, null)) scheduleHostRender();
        },
        seconds * 1000 + PACED_GRACE_MS
      );
  }
  if (question.image) hostShareImage(question.image.id, player.id);
  hostSend(
    () => ({
      ...hostQuestionMessage(host, qIdx),
      ...(player.redeem?.on
        ? { redeem: { n: player.redeem.count - player.redeem.queue.length, of: player.redeem.count } }
        : {}),
      index: player.qi,
      pre: 0,
      anim: host.quiz.animation || '',
      left: seconds ? Math.max(0, seconds * 1000 - (Date.now() - player.qStart)) : null,
      paced: true,
      ps: gameUsed(host.rules) ? hostPS(host, player) : undefined,
    }),
    player.id
  );
}

// Records one player's result for question `index` (optionIndex null = time ran out) and sends them the feedback.
// Returns true when something was recorded.
function pacedResolve(host, player, index, optionIndex, pu) {
  if (state.host !== host || host.status !== 'paced' || player.done || player.qi !== index || player.fb) return false;
  window.clearTimeout(player.qTimer);
  const qIdx = pacedQIdx(host, player);
  const question = host.quiz.questions[qIdx];
  const seconds = host.quiz.secondsPerQuestion;
  const elapsed = Math.max(0, Date.now() - player.qStart);
  const answered = optionIndex !== null;
  const ok = answered && choiceOk(question, optionIndex);
  if (player.redeem?.on) {
    const gained = ok ? Math.max(0, (host.rules.pts || POINTS_DEFAULT).correct) : 0;
    player.score = addPoints(player.score, gained);
    if (ok) {
      player.redeem.won += 1;
      player.redeem.points += gained;
    }
    host.boardDirty = true;
    player.fb = {
      type: 'paced_feedback',
      redeem: true,
      index,
      total: host.quiz.questions.length,
      ok,
      answered,
      gained,
      fx: null,
      prompt: question.prompt,
      score: player.score,
      correctIndex: question.correctIndex,
      correctIndexes: correctOf(question),
      options: question.options,
      accepted: isText(question) ? question.accepted : undefined,
      ...(isText(question) ? { picked: optionIndex } : {}),
      explanation: question.explanation || '',
      last: !player.redeem.queue.length,
    };
    hostSend(player.fb, player.id);
    return true;
  }
  const fx = scoreAnswer(host.rules, hostPS(host, player), {
    answered,
    ok,
    elapsed,
    duration: seconds * 1000,
    armed: cleanArmed(pu),
    part: host.rules.pts?.partial && answered ? partialCredit(question, optionIndex) : 0,
    neutral: !isScored(question),
  });
  const gained = fx.gained;
  player.score = addPoints(player.score, gained);
  player.answered = true;
  host.boardDirty = true;
  const stat = (host.qStats[qIdx] ||= { right: 0, got: 0, total: 0 });
  stat.total += 1;
  if (answered) stat.got += 1;
  if (ok) stat.right += 1;
  if (answered && (question.kind === 'open' || question.kind === 'cloud'))
    (stat.texts ||= []).push(String(optionIndex));
  (host.log[player.id] ||= [])[qIdx] = answered ? optionIndex : null;
  let isLast = index + 1 >= host.quiz.questions.length;
  if (host.masteryMode && player.mastery) {
    const ad = player.mastery;
    const need = ad.need[qIdx] || 1;
    if (ok) {
      ad.hits[qIdx] = (ad.hits[qIdx] || 0) + 1;
      if (ad.hits[qIdx] >= need) ad.mastered += 1;
      else ad.queue.splice(Math.min(ad.queue.length, 2), 0, qIdx);
    } else {
      ad.hits[qIdx] = 0;
      ad.need[qIdx] = 2;
      ad.queue.splice(Math.min(ad.queue.length, 2), 0, qIdx);
    }
    if (!ad.queue.length && ad.nextChunk < host.quiz.questions.length) {
      const end = Math.min(host.quiz.questions.length, ad.nextChunk + 5);
      for (let i = ad.nextChunk; i < end; i += 1) ad.queue.push(i);
      ad.nextChunk = end;
    }
    isLast = !ad.queue.length;
  }
  if (host.revealEnd) {
    player.fb = { type: 'paced_feedback', hidden: true, index, total: host.quiz.questions.length, last: isLast };
    hostSend(player.fb, player.id);
    return true;
  }
  const place = 1 + host.players.filter(item => item.score > player.score).length;
  player.fb = {
    type: 'paced_feedback',
    index,
    total: host.quiz.questions.length,
    ok,
    answered,
    gained,
    fx,
    prompt: question.prompt,
    score: player.score,
    correctIndex: question.correctIndex,
    correctIndexes: correctOf(question),
    options: question.options,
    ...(isText(question) ? { accepted: question.accepted, picked: optionIndex } : {}),
    ...(isSpecial(question) ? { kind: question.kind, answer: answerText(question), picked: optionIndex } : {}),
    explanation: question.explanation,
    place,
    of: host.players.length,
    last: isLast,
    teams: hostTeamBoard(host),
  };
  hostSend(player.fb, player.id);
  return true;
}

function pacedAnswer(id, optionIndex, index, pu) {
  const host = state.host;
  const player = host.players.find(item => item.id === id);
  if (host.status !== 'paced' || !player || player.done || index === undefined || index !== player.qi) return false;
  if (player.fb) {
    hostSend(player.fb, id);
    return false;
  } // the reply was lost: send it again
  const question = host.quiz.questions[pacedQIdx(host, player)];
  const choice = cleanChoice(question, optionIndex);
  if (choice === null) return false;
  return pacedResolve(host, player, index, choice, pu);
}

const pacedFinishedMessage = (host, waiting) => ({
  type: 'finished',
  scores: hostBoard(host),
  teams: hostTeamBoard(host),
  title: host.quiz.title,
  waiting,
});

function pacedNext(id, index) {
  const host = state.host;
  const player = host.players.find(item => item.id === id);
  if (host.status !== 'paced' || !player || !Number.isInteger(index)) return false;
  const total = host.quiz.questions.length;
  if (index === player.qi && player.fb) {
    player.qi += 1;
    player.fb = null;
    if (host.masteryMode && player.mastery) {
      if (!player.mastery.queue.length) {
        player.done = true;
        hostSendReview(host, player);
        hostSend(pacedFinishedMessage(host, true), id);
        return true;
      }
      player.qIdx = player.mastery.queue.shift();
      pacedSendQuestion(host, player, false);
      return true;
    }
    if (player.redeem?.on) {
      if (player.redeem.queue.length) {
        player.qIdx = player.redeem.queue.shift();
        pacedSendQuestion(host, player, false);
        return true;
      }
      player.redeem.on = false;
      player.done = true;
      hostSendReview(host, player);
      hostSend(pacedFinishedMessage(host, true), id);
      return true;
    }
    if (player.qi >= total) {
      if (pacedStartRedemption(host, player)) return true;
      player.done = true;
      hostSendReview(host, player);
      hostSend(pacedFinishedMessage(host, true), id);
      return true;
    }
    pacedSendQuestion(host, player, false);
    return true;
  }
  if (player.done && index === player.qi - 1) hostSend(pacedFinishedMessage(host, true), id);
  else if (index === player.qi - 1) pacedSendQuestion(host, player, true); // the question was lost: send it again
  return false;
}

function pacedProgressHTML(host) {
  const total = host.quiz.questions.length;
  const rows = (
    host.revealEnd && host.status !== 'finished'
      ? [...hostStandings(host)].sort((a, b) => a.name.localeCompare(b.name))
      : hostStandings(host)
  )
    .map(row => {
      const player = host.players.find(item => item.id === row.id);
      const progress = player.done
        ? `Finished${player.redeem?.won ? ` (won back ${player.redeem.won})` : ''}`
        : player.redeem?.on
          ? `Redemption ${player.redeem.count - player.redeem.queue.length}/${player.redeem.count}`
          : `Q${Math.min(total, (player.qi || 0) + 1)}/${total}`;
      const hide = host.revealEnd && host.status !== 'finished';
      return `<div class="player-row"><span>${hide ? '' : `${ordinal(row.rank)} `}${escapeHTML(row.name)}${host.teams && player.team != null ? ` · ${TEAM_NAMES[player.team]}` : ''}</span><span>${progress}${hide ? '' : ` · ${row.score.toLocaleString()} pts`}${host.status !== 'finished' && typeof kickButtonHTML === 'function' ? ` ${kickButtonHTML(row)}` : ''}</span></div>`;
    })
    .join('');
  const finished = host.players.filter(player => player.done).length;
  return `${hostTeamsHTML(host)}<div class="player-list"><div class="player-list-head"><span>PROGRESS</span><span>${finished}/${host.players.length} finished</span></div>${rows || '<div class="player-empty">No players yet.</div>'}</div>`;
}

// --- player: student-paced feedback and teams ---
function playerSendBody(player, body) {
  const channel = player.game?.channel;
  if (channel?.readyState === 'open') {
    try {
      channel.send(JSON.stringify(body));
      return true;
    } catch {
      /* use the hub */
    }
  }
  if (player.ws?.readyState !== WebSocket.OPEN) {
    toast('Disconnected from the room.', 'error');
    return false;
  }
  seal(player.key, body)
    .then(sealed => {
      if (player.ws.readyState === WebSocket.OPEN) player.ws.send(JSON.stringify(sealed));
    })
    .catch(() => {});
  return true;
}

function playerPacedArrived() {
  const player = state.player;
  if (!player) return;
  window.clearTimeout(player.nextTimer);
  player.nextTries = 0;
}

function playerOnPacedFeedback(message) {
  const player = state.player;
  if (!player || (player.current && message.index !== player.current.index)) return;
  window.clearTimeout(player.ackTimer);
  player.ackIndex = message.index;
  player.status = 'review';
  player.answered = true;
  player.score = message.score ?? player.score;
  player.feedback = message;
  stopPlayerTimer();
  if (!message.hidden) sqResultSound(Boolean(message.ok), message.fx?.streak || 0);
  renderLivePacedFeedback();
  if (message.hidden) playerSendNext(message.index); // answers are revealed at the end: go straight on
}

function renderLivePacedFeedback() {
  const player = state.player;
  const f = player.feedback;
  if (!f) return;
  if (f.hidden) {
    $('#livePlayerStage').innerHTML =
      `<div class="play-card result-hero"><div class="result-score">${ico('check')}</div><h2>Answer saved</h2><p class="saved-note">Answers are shown when you finish the last question.</p><button class="button button-primary" id="liveNextButton">${f.last ? 'Finish' : 'Next question →'}</button></div>`;
    $('#liveNextButton').addEventListener('click', () => playerSendNext(f.index));
    return;
  }
  if (gameUsed(player.rules) && f.fx) {
    const view = liveReviewView(
      player,
      f,
      f.fx,
      f.score,
      f.place,
      f.of,
      f.teams?.length
        ? `<div class="board-text">${boardTextHTML(f.teams, player.team ? `team-${player.team.index}` : null, 6)}</div>`
        : '',
      { id: 'liveNextButton', label: f.last ? 'See results' : 'Next question →' }
    );
    if (afterMode(player.rules) === 'quick') {
      $('#livePlayerStage').innerHTML = answerQuickHTML(view);
      state.playerTimer = runQuickBar(() => {
        if (state.player === player && player.feedback === f && player.status === 'review') playerSendNext(f.index);
      });
    } else {
      $('#livePlayerStage').innerHTML = answerReviewHTML(view);
      $('#liveNextButton').addEventListener('click', () => playerSendNext(f.index));
    }
    return;
  }
  const answer = Array.isArray(f.accepted)
    ? f.accepted.join(' / ')
    : (f.correctIndexes || [f.correctIndex])
        .map(index => f.options?.[index])
        .filter(Boolean)
        .join(', ');
  const board = f.teams?.length
    ? `<div class="board-text">${boardTextHTML(f.teams, player.team ? `team-${player.team.index}` : null, 6)}</div>`
    : '';
  $('#livePlayerStage').innerHTML =
    `<div class="play-card result-hero"><div class="result-score">${f.ok ? '✓' : '✗'}</div><h2>${f.redeem ? (f.ok ? 'Won back!' : f.answered ? 'Not this time' : 'Time is up') : f.ok ? 'Correct!' : f.fx?.partial ? 'Partly right' : f.answered ? 'Not quite' : 'Time is up'}</h2>${f.ok ? `<p>${fmtPts(Number(f.gained) || 0)} points</p>` : `${Number(f.gained) ? `<p>${fmtPts(Number(f.gained))} points</p>` : ''}<p>The correct answer was <strong>${richText(answer)}</strong>.</p>`}${f.explanation ? `<p>${richText(f.explanation)}</p>` : ''}<p><strong>You are ${ordinal(f.place)} of ${f.of}</strong> · ${Number(f.score).toLocaleString()} points</p>${board}<button class="button button-primary" id="liveNextButton">${f.last ? 'See results' : 'Next question →'}</button></div>`;
  $('#liveNextButton').addEventListener('click', () => playerSendNext(f.index));
}

// The host answers `next` with the next question. If nothing arrives, ask again a few times (the host ignores repeats).
function playerSendNext(index) {
  const player = state.player;
  if (!player) return;
  const button = $('#liveNextButton');
  if (button) button.disabled = true;
  window.clearTimeout(player.nextTimer);
  if (!playerSendBody(player, { type: 'next', index })) {
    if (button) button.disabled = false;
    return;
  }
  player.nextTimer = window.setTimeout(() => {
    if (state.player !== player || player.feedback?.index !== index || player.status !== 'review') return;
    player.nextTries = (player.nextTries || 0) + 1;
    if (player.nextTries < 5) playerSendNext(index);
    else if ($('#liveNextButton')) $('#liveNextButton').disabled = false;
  }, 4000);
}
