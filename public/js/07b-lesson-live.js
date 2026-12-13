/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* Live lessons, flashcards and passages. (Flashcards are a lesson shown card by card: the front first, the back when the host
   reveals it; the back is not sent before that. A passage is a normal quiz room; the passage text is sent to each player when
   they join, in small frames, and shown above every question.)
   Live lessons, paced by the host. The room, the encryption, image delivery and direct links are the quiz ones (07/08);
   a lesson only changes what is sent and drawn:
     host -> players   {type:'slide', index, total, title, blocks, image}   one per slide, to everyone (and to late joiners)
                       {type:'lesson_end', title}
   Host notes (slide.notes) never leave the host's browser. Players send nothing and get no score. For the shared image code
   host.quiz.questions is the list of slides (a slide has .image, like a question). */

function hostSlideMessage(host) {
  const slide = host.quiz.slides[host.questionIndex];
  const info = slide.image ? host.images[slide.image.id] : null;
  const image = info
    ? { id: slide.image.id, alt: slide.image.alt, relay: info.relay, p2p: Boolean(host.bundle) }
    : null;
  const hidden = host.deck && !host.revealed; // the back of a card stays on the host's screen until it is revealed
  return {
    type: 'slide',
    index: host.questionIndex,
    total: host.quiz.slides.length,
    title: slide.title,
    blocks: hidden ? [] : slide.blocks,
    image,
    deck: host.deck ? (host.revealed ? 'back' : 'front') : undefined,
  };
}

function hostCardFlip() {
  const host = state.host;
  if (!host?.deck || host.status !== 'live' || host.revealed) return;
  host.revealed = true;
  hostSend(() => hostSlideMessage(host));
  renderHostPanel();
}

function hostSlide(index) {
  const host = state.host;
  if (!host?.lesson || index < 0) return;
  if (index >= host.quiz.slides.length) return hostEnd();
  const slide = host.quiz.slides[index];
  window.clearTimeout(host.timer);
  Object.assign(host, {
    status: 'live',
    revealed: false,
    questionIndex: index,
    currentPrompt: slide.title,
    currentImage: slide.image || null,
  });
  if (slide.image) hostShareImage(slide.image.id);
  hostSend(() => hostSlideMessage(host));
  renderHostPanel();
}

const lessonStatusLabel = host =>
  ({
    connecting: 'Connecting…',
    waiting: 'Ready to start',
    live: host.deck ? 'Showing cards' : 'Teaching',
    review: host.deck ? 'Showing cards' : 'Teaching',
    finished: host.deck ? 'Cards finished' : 'Lesson finished',
    disconnected: 'Hub unreachable',
    reconnecting: 'Reconnecting…',
  })[host.status] || host.status;

function lessonControlsHTML(host) {
  if (host.status === 'waiting' || host.status === 'connecting')
    return `<button class="button button-primary" id="lessonStartButton"${host.status === 'waiting' ? '' : ' disabled'}>${host.deck ? 'Start cards' : 'Start lesson'} →</button>`;
  if (host.status === 'finished') return '';
  const last = host.questionIndex + 1 >= host.quiz.slides.length;
  const prev = `<button class="button" id="lessonPrevButton"${host.questionIndex > 0 ? '' : ' disabled'}>← Previous</button>`;
  if (host.deck && !host.revealed)
    return `${prev}<button class="button button-primary" id="cardFlipButton">Show answer</button>`;
  return `${prev}<button class="button button-primary" id="lessonNextButton">${last ? (host.deck ? 'Finish cards' : 'Finish lesson') : host.deck ? 'Next card →' : 'Next slide →'}</button>`;
}

// The slide as the host sees it: the same content the players get, plus the notes that only the host sees.
function lessonSlideHTML(host) {
  const slide = host.quiz.slides[host.questionIndex];
  if (!slide) return '';
  const body = host.deck
    ? `<p class="slide-host-notes"><span>${host.revealed ? 'ANSWER SHOWN TO PLAYERS' : 'ANSWER (ONLY YOU SEE IT)'}</span> ${slide.blocks.map(block => escapeHTML(block.text)).join('<br>')}</p>`
    : `${slideBodyHTML(slide.blocks)}${slide.notes ? `<p class="slide-host-notes"><span>HOST NOTES</span> ${escapeHTML(slide.notes)}</p>` : ''}`;
  return `<div class="host-question-info"><strong>${escapeHTML(slide.title)}</strong>${slide.image ? mediaHTML(slide.image, 'Image not found on this device.') : ''}${body}<span>${host.deck ? 'Card' : 'Slide'} ${host.questionIndex + 1} of ${host.quiz.slides.length} · ${host.players.length} player${host.players.length === 1 ? '' : 's'} following</span></div>`;
}

function bindLessonHost(host) {
  $('#lessonStartButton')?.addEventListener('click', () => hostSlide(0));
  $('#lessonPrevButton')?.addEventListener('click', () => hostSlide(host.questionIndex - 1));
  $('#lessonNextButton')?.addEventListener('click', () => hostSlide(host.questionIndex + 1));
  $('#cardFlipButton')?.addEventListener('click', hostCardFlip);
}

/* ---------- Player side ---------- */
function playerOnSlide(message) {
  const player = state.player;
  const index = Number(message.index);
  const total = Number(message.total);
  if (!player || !Number.isInteger(index) || !Number.isInteger(total) || index < 0 || total < 1 || index >= total)
    return;
  const blocks = (Array.isArray(message.blocks) ? message.blocks : [])
    .slice(0, 100)
    .map(block => ({ k: block?.k === 'li' ? 'li' : 'p', text: String(block?.text ?? '').slice(0, 2000) }));
  const image =
    message.image && MEDIA_ID.test(String(message.image.id))
      ? {
          id: String(message.image.id),
          alt: String(message.image.alt || '').slice(0, 120),
          relay: Boolean(message.image.relay),
          p2p: Boolean(message.image.p2p),
        }
      : null;
  player.status = 'live';
  const side = message.deck === 'front' || message.deck === 'back' ? message.deck : '';
  player.slide = { index, total, title: String(message.title ?? '').slice(0, 200), blocks, image, side };
  renderLiveSlide();
}

function renderLiveSlide() {
  const player = state.player;
  const slide = player?.slide;
  if (!slide) return;
  const image = slide.image
    ? mediaHTML(
        { id: `live:${slide.image.id}`, alt: slide.image.alt },
        slide.image.relay
          ? 'Loading image…'
          : slide.image.p2p
            ? 'Download the lesson pictures to see this image.'
            : 'This image is shown on the host\u2019s screen.'
      ) + (slide.image.p2p ? p2pCardHTML(player) : '')
    : '';
  if (slide.side) {
    const back = slide.side === 'back';
    $('#livePlayerStage').innerHTML = `<div class="play-card">
    <div class="play-progress-row"><span>CARD ${slide.index + 1} / ${slide.total}</span><span>LIVE CARDS · ${escapeHTML(player.name)}</span></div>
    <div class="progress-track"><div class="progress-fill" style="width:${((slide.index + 1) / slide.total) * 100}%"></div></div>
    <div class="flash-card${back ? ' flipped' : ''}"><span class="flash-side">${back ? 'BACK' : 'FRONT'}</span>${back ? `<span class="flash-text">${slide.blocks.map(block => escapeHTML(block.text)).join('<br>')}</span><span class="flash-front-small">${escapeHTML(slide.title)}</span>` : `<span class="flash-text">${escapeHTML(slide.title)}</span>${image}`}</div>
    <div class="play-bottom"><span class="timer-chip">${back ? 'The host moves to the next card' : 'Think of the answer. The host will show it'}</span></div>
  </div>`;
    hydrateMedia($('#livePlayerStage'));
    updateP2PUi();
    return;
  }
  $('#livePlayerStage').innerHTML = `<div class="play-card">
    <div class="play-progress-row"><span>SLIDE ${slide.index + 1} / ${slide.total}</span><span>LIVE LESSON · ${escapeHTML(player.name)}</span></div>
    <div class="progress-track"><div class="progress-fill" style="width:${((slide.index + 1) / slide.total) * 100}%"></div></div>
    <h2 class="play-question">${escapeHTML(slide.title)}</h2>
    ${image}
    ${slideBodyHTML(slide.blocks)}
    <div class="play-bottom"><span class="timer-chip">The host moves the slides</span></div>
  </div>`;
  hydrateMedia($('#livePlayerStage'));
  updateP2PUi();
}

function playerOnLessonEnd(message) {
  const player = state.player;
  if (!player) return;
  player.status = 'finished';
  $('#livePlayerStage').innerHTML =
    `<div class="play-card result-hero"><div class="result-score">✓</div><h2>${message.deck ? 'Cards complete' : 'Lesson complete'}</h2><p>${escapeHTML(String(message.title || player.title || 'Thanks for joining.').slice(0, 100))}</p><button class="button button-primary" id="leaveLiveButton">Back to dashboard</button></div>`;
  $('#leaveLiveButton').addEventListener('click', leaveLiveRoom);
}

/* ---------- Live passage: the text travels in small frames ---------- */
const PASSAGE_FRAME_CHARS = 1800; // text per sealed frame, so a frame stays far under the hub's 12,000-character limit (3-byte characters included)

function passageFrames(paragraphs) {
  const parts = [];
  for (const paragraph of paragraphs) {
    let rest = paragraph;
    let cont = false;
    while (rest.length) {
      let cut = rest.length;
      if (cut > PASSAGE_FRAME_CHARS) {
        cut = rest.lastIndexOf(' ', PASSAGE_FRAME_CHARS);
        if (cut < PASSAGE_FRAME_CHARS / 2) cut = PASSAGE_FRAME_CHARS;
      }
      parts.push({ t: rest.slice(0, cut), c: cont });
      rest = rest.slice(cut).replace(/^ /, '');
      cont = true;
    }
  }
  const groups = [];
  let current = [];
  let size = 0;
  for (const part of parts) {
    if (current.length && size + part.t.length > PASSAGE_FRAME_CHARS) {
      groups.push(current);
      current = [];
      size = 0;
    }
    current.push(part);
    size += part.t.length;
  }
  if (current.length) groups.push(current);
  return groups.map((group, i) => ({ type: 'passage', i, n: groups.length, parts: group }));
}

// Sent to each player as they join (the questions come later, from the normal quiz flow); the text carries no answers.
function hostSendPassage(host, to) {
  host.passageFrames ||= passageFrames(host.quiz.passage);
  host.passageFrames.forEach(frame => hostSend(frame, to));
}

function playerOnPassage(message) {
  const player = state.player;
  const i = Number(message.i);
  const n = Number(message.n);
  if (
    !player ||
    !Number.isInteger(i) ||
    !Number.isInteger(n) ||
    n < 1 ||
    n > 40 ||
    i < 0 ||
    i >= n ||
    !Array.isArray(message.parts) ||
    message.parts.length > 60
  )
    return;
  if (!player.passageBuild || player.passageBuild.n !== n) player.passageBuild = { n, frames: [] };
  player.passageBuild.frames[i] = message.parts.map(part => ({
    t: String(part?.t ?? '').slice(0, PASSAGE_FRAME_CHARS + 50),
    c: Boolean(part?.c),
  }));
  if (player.passageBuild.frames.filter(Boolean).length < n) return;
  const paragraphs = [];
  for (const part of player.passageBuild.frames.flat()) {
    if (part.c && paragraphs.length) paragraphs[paragraphs.length - 1] += ` ${part.t}`;
    else paragraphs.push(part.t);
  }
  player.passage = paragraphs;
  player.passageBuild = null;
  if (player.status === 'live' && player.current && !player.answered && $('#livePlayerStage [data-passage-wait]'))
    renderLiveQuestion();
}

// The passage above a live question: open by default; if the player closes it, it stays closed for the next questions.
function livePassageHTML(player) {
  if (!player.passage)
    return player.passageExpected ? '<p class="room-code-help" data-passage-wait>Loading the passage…</p>' : '';
  return `<details class="passage-fold" data-passage-fold${player.passageClosed ? '' : ' open'}><summary>Passage</summary><div class="passage-text">${passageParagraphs(player.passage)}</div></details>`;
}
