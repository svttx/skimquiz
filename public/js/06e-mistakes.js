/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* "My mistakes": every question a student got wrong, from solo practice, homework and live games, kept only in this browser
   (localStorage `skimquiz-mistakes`), to practise again. Recorded only where the right answer is already on the screen (never in
   graded homework before the due date, never while "answers at the end" hides them). Getting a question right twice in a row takes
   it off the list. Nothing is sent anywhere. */
const MISTAKES_KEY = 'skimquiz-mistakes';
const MISTAKES_MAX = 300;
const MISTAKES_LEARNED = 2; // right this many times in a row = learned

const mistakesAll = () => {
  try {
    const list = JSON.parse(localStorage.getItem(MISTAKES_KEY) || '[]');
    return Array.isArray(list) ? list.filter(m => m && typeof m.id === 'string' && typeof m.prompt === 'string') : [];
  } catch {
    return [];
  }
};
const mistakesSave = list => {
  try {
    localStorage.setItem(MISTAKES_KEY, JSON.stringify(list.slice(0, MISTAKES_MAX)));
  } catch {
    /* storage full: the list stays as it was */
  }
};
function mistakesId(title, prompt, options) {
  let h = 5381;
  for (const ch of `${title}\u0001${prompt}\u0001${(options || []).join('\u0002')}`)
    h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return h.toString(36);
}

// question: as played (options may be shuffled; correctIndexes match them). ok: whether the student got it right.
function mistakesRecord(quiz, question, ok) {
  if (!question || typeof question.prompt !== 'string' || isSpecial(question)) return; // only choice and typed questions go to My mistakes
  const list = mistakesAll();
  const id = quiz?.mistakes
    ? quiz.questions?.[question.orig]?.mid
    : mistakesId(
        quiz?.title || '',
        question.prompt,
        question.kind === 'text' ? question.accepted : [...(question.options || [])].sort()
      );
  if (!id) return;
  const at = list.findIndex(m => m.id === id);
  if (ok) {
    if (at < 0) return;
    list[at].right = (list[at].right || 0) + 1;
    if (list[at].right >= MISTAKES_LEARNED) list.splice(at, 1);
    mistakesSave(list);
    return;
  }
  const text = question.kind === 'text';
  const item =
    at >= 0
      ? list.splice(at, 1)[0]
      : {
          id,
          title: String(quiz?.title || 'Quiz').slice(0, 120),
          prompt: question.prompt.slice(0, 600),
          kind: text ? 'text' : 'choice',
          options: text ? [] : question.options.map(o => String(o).slice(0, 300)),
          correct: text
            ? []
            : (Array.isArray(question.correctIndexes) && question.correctIndexes.length
                ? question.correctIndexes
                : [question.correctIndex]
              ).filter(n => Number.isInteger(n)),
          accepted: text ? (question.accepted || []).slice(0, 20) : [],
          explanation: String(question.explanation || '').slice(0, 600),
          image: question.image?.id ? { id: question.image.id, alt: question.image.alt || '' } : null,
          wrong: 0,
        };
  item.wrong = (item.wrong || 0) + 1;
  item.right = 0;
  item.at = Date.now();
  list.unshift(item);
  mistakesSave(list);
}

// Live games: the reveal message carries the question, its right answers and the player's own pick.
function mistakesFromReveal(title, reveal, picked) {
  if (!reveal || reveal.hidden || typeof reveal.prompt !== 'string') return;
  const text = Array.isArray(reveal.accepted);
  const correct = reveal.correctIndexes || [reveal.correctIndex];
  const ok = text
    ? typeof picked === 'string' && reveal.accepted.some(a => normText(a) === normText(picked))
    : picked != null && JSON.stringify([...[].concat(picked)].sort()) === JSON.stringify([...correct].sort());
  mistakesRecord(
    { title },
    {
      prompt: reveal.prompt,
      kind: text ? 'text' : 'choice',
      options: reveal.options || [],
      correctIndexes: correct,
      correctIndex: correct[0],
      accepted: reveal.accepted,
      explanation: reveal.explanation,
    },
    ok
  );
}

// A quiz made of the saved mistakes, played like any other (each answer updates the list through mistakesRecord).
function mistakesQuiz(items) {
  return {
    type: 'quiz',
    mistakes: true,
    title: 'My mistakes',
    description: '',
    secondsPerQuestion: 0,
    shuffleQuestions: true,
    shuffleOptions: true,
    questions: items.map(m =>
      m.kind === 'text'
        ? {
            kind: 'text',
            prompt: m.prompt,
            options: [],
            accepted: m.accepted,
            correctIndex: -1,
            correctIndexes: [],
            multi: false,
            explanation: m.explanation,
            image: m.image,
            mid: m.id,
          }
        : {
            prompt: m.prompt,
            options: m.options,
            correctIndex: m.correct[0],
            correctIndexes: m.correct,
            multi: m.correct.length > 1,
            explanation: m.explanation,
            image: m.image,
            mid: m.id,
          }
    ),
  };
}

function renderMistakes() {
  const stage = $('#mistakesStage');
  if (!stage) return;
  const list = mistakesAll();
  if (!list.length) {
    stage.innerHTML = `<div class="panel"><h1>My mistakes</h1><p>No mistakes saved. When you get a question wrong in practice, homework or a live game, it appears here so you can practise it again.</p><p class="muted small">${ico('lock', 'ico-s')} Kept only on this device.</p><div class="actions"><button class="button" id="mistakesBack" type="button">Back</button></div></div>`;
    $('#mistakesBack').addEventListener('click', () => setView('dashboard'));
    return;
  }
  const groups = new Map();
  for (const m of list) groups.set(m.title, [...(groups.get(m.title) || []), m]);
  const answer = m => (m.kind === 'text' ? m.accepted.join(' / ') : m.correct.map(i => m.options[i]).join(', '));
  stage.innerHTML = `<div class="panel"><h1>My mistakes</h1>
      <p>${list.length} question${list.length === 1 ? '' : 's'} to practise. Get one right twice in a row and it leaves the list.</p>
      <p class="muted small">${ico('lock', 'ico-s')} Kept only on this device. Nothing is sent anywhere.</p>
      <div class="actions"><button class="button button-primary" id="mistakesPlayAll" type="button">Practise ${list.length > 10 ? '10 at random' : 'all'}</button>${list.length > 10 ? `<button class="button" id="mistakesPlayEvery" type="button">Practise all ${list.length}</button>` : ''}<button class="button" id="mistakesClear" type="button">Clear the list</button></div></div>
    ${[...groups.entries()].map(([title, items]) => `<div class="panel mistakes-group"><h2 translate="no">${escapeHTML(title)}</h2><ol class="mistakes-list">${items.map(m => `<li><div><strong translate="no">${richText(m.prompt)}</strong><div class="muted small"><span>Right answer:</span> <span translate="no">${richText(answer(m))}</span>${m.wrong > 1 ? `<span> · wrong ${m.wrong} times</span>` : ''}</div></div><button class="small-button" type="button" data-mistake-del="${escapeHTML(m.id)}" aria-label="Remove">Remove</button></li>`).join('')}</ol></div>`).join('')}`;
  const play = items => {
    state.mistakesPlaying = true;
    startLocalQuiz(mistakesQuiz(items));
  };
  $('#mistakesPlayAll').addEventListener('click', () =>
    play(list.length > 10 ? shuffleArray(list).slice(0, 10) : list)
  );
  $('#mistakesPlayEvery')?.addEventListener('click', () => play(list));
  $('#mistakesClear').addEventListener('click', () => {
    if (window.confirm(i18nT('Clear every saved mistake on this device?'))) {
      mistakesSave([]);
      renderMistakes();
      syncMistakesCard();
    }
  });
  $$('[data-mistake-del]', stage).forEach(button =>
    button.addEventListener('click', () => {
      mistakesSave(mistakesAll().filter(m => m.id !== button.dataset.mistakeDel));
      renderMistakes();
      syncMistakesCard();
    })
  );
}
