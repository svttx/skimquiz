/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* Playing the other formats on this device. They share the play screen (#playStage) and state.localRun with quiz play;
   run.kind tells them apart ('lesson', 'cards'; a passage is a normal quiz run whose quiz has a passage). */

// The passage shown above each question. Open by default; if the player closes it, it stays closed for the next questions.
function passageFoldHTML(quiz) {
  if (!quiz?.passage) return '';
  return `<details class="passage-fold" data-passage-fold${state.localRun?.passageClosed ? '' : ' open'}><summary>Passage</summary><div class="passage-text">${passageParagraphs(quiz.passage)}</div></details>`;
}

document.addEventListener(
  'toggle',
  event => {
    const fold = event.target;
    if (!fold?.matches?.('[data-passage-fold]')) return;
    if (state.view === 'livePlayer' && state.player) state.player.passageClosed = !fold.open;
    else if (state.localRun) state.localRun.passageClosed = !fold.open;
  },
  true
);

function renderLocalPassage() {
  const run = state.localRun;
  if (!run) return;
  $('#playStage').innerHTML = `<div class="play-card">
    <div class="play-progress-row"><span>READ THE PASSAGE</span><span>${run.questions.length} QUESTION${run.questions.length === 1 ? '' : 'S'} AFTER</span></div>
    <h2 class="play-question">${escapeHTML(run.quiz.title)}</h2>
    <div class="passage-text passage-full">${passageParagraphs(run.quiz.passage)}</div>
    <div class="play-bottom"><span class="timer-chip">Take your time</span><button class="button button-primary" id="passageStart">Start the questions →</button></div>
  </div>`;
  $('#passageStart').addEventListener('click', () => {
    if (state.localRun === run) renderLocalQuestion();
  });
}

/* ---------- Lesson: slides ---------- */
function startLocalLesson(lesson) {
  state.localRun = { kind: 'lesson', lesson, index: 0 };
  setView('play');
  $('#playModeLabel').textContent = 'LESSON';
  renderLocalSlide();
}

function renderLocalSlide() {
  const run = state.localRun;
  if (!run || run.kind !== 'lesson') return;
  const { slides, title } = run.lesson;
  if (run.index >= slides.length) return renderLocalLessonDone();
  const slide = slides[run.index];
  const last = run.index === slides.length - 1;
  $('#playStage').innerHTML = `<div class="play-card">
    <div class="play-progress-row"><span>SLIDE ${run.index + 1} / ${slides.length}</span><span>${escapeHTML(title)}</span></div>
    <div class="progress-track"><div class="progress-fill" style="width:${((run.index + 1) / slides.length) * 100}%"></div></div>
    <h2 class="play-question">${escapeHTML(slide.title)}</h2>
    ${mediaHTML(slide.image)}
    ${slideBodyHTML(slide.blocks)}
    ${slide.notes ? `<details class="slide-notes"><summary>Notes</summary><p>${escapeHTML(slide.notes)}</p></details>` : ''}
    <div class="play-bottom"><button class="button" id="slidePrev"${run.index === 0 ? ' disabled' : ''}>← Back</button><button class="button button-primary" id="slideNext">${last ? 'Finish lesson' : 'Next slide →'}</button></div>
  </div>`;
  hydrateMedia($('#playStage'));
  $('#slidePrev').addEventListener('click', () => {
    if (run.index > 0) {
      run.index -= 1;
      renderLocalSlide();
    }
  });
  $('#slideNext').addEventListener('click', () => {
    run.index += 1;
    renderLocalSlide();
  });
}

function renderLocalLessonDone() {
  const run = state.localRun;
  $('#playStage').innerHTML = `<div class="play-card result-hero">
    <div class="result-score">✓</div>
    <h2>Lesson complete</h2>
    <p>You went through all ${run.lesson.slides.length} slides of <strong>${escapeHTML(run.lesson.title)}</strong>.</p>
    <div class="heading-actions"><button class="button" id="lessonAgain">Start again</button><button class="button button-primary" id="finishLocalButton">Back to dashboard</button></div>
  </div>`;
  $('#lessonAgain').addEventListener('click', () => {
    run.index = 0;
    renderLocalSlide();
  });
  $('#finishLocalButton').addEventListener('click', () => {
    state.localRun = null;
    setView('dashboard');
  });
}

/* ---------- Flashcards: flip, then rate yourself ---------- */
function startLocalCards(set) {
  const cards = set.shuffleCards ? shuffleArray(set.cards) : set.cards;
  state.localRun = { kind: 'cards', set, deck: cards, index: 0, flipped: false, got: 0, missed: [], round: 1 };
  setView('play');
  $('#playModeLabel').textContent = 'FLASHCARDS';
  renderLocalCard();
}

function renderLocalCard() {
  const run = state.localRun;
  if (!run || run.kind !== 'cards') return;
  if (run.index >= run.deck.length) return renderLocalCardsDone();
  const card = run.deck[run.index];
  const progress = (run.index / run.deck.length) * 100;
  $('#playStage').innerHTML = `<div class="play-card">
    <div class="play-progress-row"><span>CARD ${run.index + 1} / ${run.deck.length}${run.round > 1 ? ` · ROUND ${run.round}` : ''}</span><span>${run.got} GOT IT</span></div>
    <div class="progress-track"><div class="progress-fill" style="width:${progress}%"></div></div>
    <button class="flash-card${run.flipped ? ' flipped' : ''}" id="flashCard" aria-live="polite" aria-label="${run.flipped ? 'Answer shown' : 'Show the answer'}">
      <span class="flash-side">${run.flipped ? 'BACK' : 'FRONT'}</span>
      ${run.flipped ? `<span class="flash-text">${richText(card.back).replace(/\n/g, '<br>')}</span><span class="flash-front-small">${richText(card.front)}</span>` : `<span class="flash-text">${richText(card.front)}</span>${mediaHTML(card.image)}`}
    </button>
    <div class="play-bottom">${
      run.flipped
        ? '<button class="button" id="cardMiss">Still learning</button><button class="button button-primary" id="cardGot">Got it</button>'
        : '<span class="timer-chip">Think of the answer, then flip</span><button class="button button-primary" id="cardFlip">Show answer</button>'
    }</div>
  </div>`;
  hydrateMedia($('#playStage'));
  const flip = () => {
    if (state.localRun === run && !run.flipped) {
      run.flipped = true;
      renderLocalCard();
    }
  };
  const rate = ok => {
    if (state.localRun !== run || !run.flipped) return;
    if (ok) run.got += 1;
    else run.missed.push(card);
    run.index += 1;
    run.flipped = false;
    renderLocalCard();
  };
  if (!run.flipped) {
    $('#flashCard').addEventListener('click', flip);
    $('#cardFlip').addEventListener('click', flip);
  } else {
    $('#cardGot').addEventListener('click', () => rate(true));
    $('#cardMiss').addEventListener('click', () => rate(false));
  }
}

function renderLocalCardsDone() {
  const run = state.localRun;
  const total = run.deck.length;
  const percent = Math.round((run.got / total) * 100);
  $('#playStage').innerHTML = `<div class="play-card result-hero">
    <div class="result-score">${percent}%</div>
    <h2>${run.missed.length ? 'Nearly there' : 'All cards learned'}</h2>
    <p><strong>${escapeHTML(run.set.title)}</strong>${run.round > 1 ? ` · round ${run.round}` : ''}</p>
    <div class="result-stats"><div class="result-stat"><strong>${run.got}/${total}</strong><span>Got it</span></div><div class="result-stat"><strong>${run.missed.length}</strong><span>Still learning</span></div></div>
    <div class="heading-actions">${run.missed.length ? `<button class="button button-primary" id="cardsReview">Review ${run.missed.length} missed</button>` : ''}<button class="button${run.missed.length ? '' : ' button-primary'}" id="finishLocalButton">Back to dashboard</button></div>
  </div>`;
  $('#finishLocalButton').addEventListener('click', () => {
    state.localRun = null;
    setView('dashboard');
  });
  $('#cardsReview')?.addEventListener('click', () => {
    Object.assign(run, {
      deck: shuffleArray(run.missed),
      missed: [],
      index: 0,
      got: 0,
      flipped: false,
      round: run.round + 1,
    });
    renderLocalCard();
  });
}
