/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* ---------- Builder (form editor). The textarea stays the single saved source; the builder writes into it on demand. ---------- */
// `correct` is a list of option indexes. There is no separate question type: tick one answer for a normal question, tick two or more and it
// becomes select-all-that-apply by itself (the parser derives that from the number of [x] marks).
const newQuestion = () => ({
  prompt: '',
  options: ['', '', '', ''],
  correct: [0],
  explanation: '',
  topic: '',
  image: null,
});

// The line under each question says what the ticks mean right now; `warn` is shown when the last tick was refused.
const modeHintText = (q, warn) =>
  q.kind === 'text'
    ? 'Players type the answer. Letter case, spaces, punctuation, accents and Kazakh letters typed on a Russian keyboard never count against them. One accepted answer per line. For a number with some leeway, write 9.8 ± 0.1 or 9.7..9.9.'
    : warn
      ? 'Tick another answer first: a question needs at least one correct answer.'
      : q.correct.length > 1
        ? `${q.correct.length} correct answers: players select all that apply and score only by picking exactly those.`
        : 'Tick the correct answer. Tick two or more and players select all that apply.';
const markMode = (card, q, warn = false) => {
  const hint = card.querySelector('[data-mode-hint]');
  if (hint) hint.textContent = modeHintText(q, warn);
};

// Identical options cannot be told apart: they are drawn red with a note, and builderGate refuses to go on until they differ.
const dupSetOf = q => new Set(duplicateOptions(q.options).flat());
function dupMessage(q) {
  const groups = duplicateOptions(q.options)
    .map(group => group.map(j => LETTERS[j]))
    .map(names =>
      `${names.slice(0, -1).join(', ')}${names.length > 2 ? ',' : ''} ${names.length > 1 ? 'and ' : ''}${names[names.length - 1]}`.trim()
    );
  if (!groups.length) return '';
  return `${groups.length === 1 ? `Options ${groups[0]} are the same.` : `${groups.map((names, k) => `${k ? 'options' : 'Options'} ${names} are the same`).join('; ')}.`} Players cannot tell them apart, so change one.`;
}
// Updates the red marking without redrawing, so typing keeps its place.
function markDuplicates(card, q) {
  const dups = dupSetOf(q);
  card.querySelectorAll('.bq-opt').forEach((row, j) => {
    row.classList.toggle('dup', dups.has(j));
    row.querySelector('[data-f=opt]')?.setAttribute('aria-invalid', String(dups.has(j)));
  });
  const note = card.querySelector('[data-dup-note]');
  const message = dupMessage(q);
  if (note) {
    note.hidden = !message;
    note.innerHTML = message
      ? `${ico('x')}<span><strong>Duplicate options.</strong> ${escapeHTML(message)}</span>`
      : '';
  }
}
// Question pool note under "Questions per play": how many of the quiz's questions each play takes.
function syncPickNote() {
  const note = $('#bPickNote');
  const b = state.builder;
  if (!note || !b) return;
  const total = b.questions.length;
  const pick = Number(b.pick) || 0;
  note.textContent =
    pick && pick < total
      ? `Each play takes ${pick} random questions from the ${total} in this quiz (homework and live rooms too).`
      : pick
        ? `This quiz has ${total} question${total === 1 ? '' : 's'}, so every play uses all of them until you add more.`
        : `Every play uses all ${total} question${total === 1 ? '' : 's'}.`;
}
// Exam question selection & custom modes UI sync.
function syncExamPoolUI() {
  const b = state.builder;
  if (!b) return;
  const isExam = Boolean(b.design);
  const poolMode = examPoolMode(b.examPool);
  const precise = isExam && poolMode === 'precise';
  const examBox = $('#bExamMinutes')?.closest('div');
  if (examBox) examBox.hidden = !isExam;
  const poolWrap = $('#bExamPoolWrap');
  if (poolWrap) poolWrap.hidden = !isExam;
  if ($('#bExamPool')) $('#bExamPool').value = poolMode;
  const mixWrap = $('#bExamMixWrap');
  if (mixWrap) mixWrap.hidden = !precise;
  const pickWrap = $('#bPickWrap');
  if (pickWrap) pickWrap.hidden = precise;
  const mix = parseExamMix(b.examMix);
  b.examMix = mix;
  ['#bExamMix1', '#bExamMix2', '#bExamMix3'].forEach((id, index) => {
    const input = $(id);
    if (input && document.activeElement !== input) input.value = String(mix[index]);
  });
  const note = $('#bExamMixNote');
  if (note) {
    const pool = [0, 0, 0];
    for (const q of b.questions) {
      const count = q.kind === 'text' ? 1 : Math.max(1, (q.correct || []).length);
      pool[Math.min(3, count) - 1] += 1;
    }
    const wanted = mix[0] + mix[1] + mix[2];
    if (!wanted) {
      note.textContent = `Set at least one count above 0, or every play will use all ${b.questions.length} question${b.questions.length === 1 ? '' : 's'}.`;
    } else {
      const short = mix.some((count, index) => count > pool[index]);
      note.textContent = short
        ? `Total: ${wanted} questions (${mix[0]} × 1-answer, ${mix[1]} × 2-answer, ${mix[2]} × 3-answer). Pool has ${pool[0]} / ${pool[1]} / ${pool[2]} — add more to reach the full mix.`
        : `Total: ${wanted} questions (${mix[0]} × 1-answer, ${mix[1]} × 2-answer, ${mix[2]} × 3-answer). Pool has ${pool[0]} / ${pool[1]} / ${pool[2]}.`;
    }
  }
  const modesWrap = $('#bExamModesWrap');
  if (!modesWrap) return;
  modesWrap.hidden = !isExam;
  const cfg = parseExamConfig(b.exam || {});
  b.exam = cfg;
  const setVal = (id, val) => {
    const el = $(id);
    if (el && document.activeElement !== el) el.value = String(val);
  };
  setVal('#bExamRule', cfg.rule);
  if ($('#bExamLivesWrap')) $('#bExamLivesWrap').hidden = cfg.rule !== 'survival';
  setVal('#bExamLives', cfg.lives);
  if ($('#bExamBankWrap')) $('#bExamBankWrap').hidden = cfg.rule !== 'timebank';
  setVal('#bExamBankStart', cfg.bankStart);
  setVal('#bExamBankBonus', cfg.bankBonus);
  setVal('#bExamBankPenalty', cfg.bankPenalty);
  setVal('#bExamSmart', cfg.smart);
  if ($('#bExamRatioWrap')) $('#bExamRatioWrap').hidden = cfg.smart !== 'ratio';
  setVal('#bExamRatio1', cfg.ratio[0]);
  setVal('#bExamRatio2', cfg.ratio[1]);
  setVal('#bExamRatio3', cfg.ratio[2]);
  if ($('#bExamGrading')) $('#bExamGrading').checked = cfg.grading;
  if ($('#bExamGradingFields')) $('#bExamGradingFields').hidden = !cfg.grading;
  setVal('#bExamPts1', cfg.points[0]);
  setVal('#bExamPts2', cfg.points[1]);
  setVal('#bExamPts3', cfg.points[2]);
  if ($('#bExamPartial')) $('#bExamPartial').checked = cfg.partial;
  setVal('#bExamPenalty', cfg.penalty);
  setVal('#bExamPass', cfg.pass);
  setVal('#bExamGrades', formatExamGrades(cfg.grades));
  setVal('#bExamTopics', formatExamTopics(cfg.topics));
  const topicCounts = new Map();
  for (const q of b.questions) {
    const t = oneLine(q.topic).replace(/^#/, '');
    if (t) topicCounts.set(t, (topicCounts.get(t) || 0) + 1);
  }
  const topicsNote = $('#bExamTopicsNote');
  if (topicsNote) {
    topicsNote.textContent = topicCounts.size
      ? `Detected topics: ${[...topicCounts.entries()].map(([t, c]) => `${t} (${c})`).join(', ')}.`
      : 'Add a Topic tag to questions in the builder (or > Topic: Name in .md) to use topic quotas.';
  }
  if ($('#bExamConfidence')) $('#bExamConfidence').checked = cfg.confidence;
  if ($('#bExamConfWrap')) $('#bExamConfWrap').hidden = !cfg.confidence;
  setVal('#bExamConfWeights', cfg.confWeights.join(', '));
  if ($('#bExamStagesWrap')) $('#bExamStagesWrap').hidden = cfg.rule !== 'standard';
  setVal('#bExamStages', formatExamStages(cfg.stages));
  if ($('#bExamStageLock')) $('#bExamStageLock').checked = cfg.stageLock;
}
// The teacher's own starting settings ("Use for my new quizzes" in Quiz settings), kept in this browser.
const QUIZ_DEFAULTS_KEY = 'skimquiz-quiz-defaults';
const QUIZ_DEFAULT_FIELDS = [
  'seconds',
  'shuffle',
  'shuffleOptions',
  'countdown',
  'pause',
  'animation',
  'design',
  'examMinutes',
  'revealEnd',
  'masteryMode',
  'redemption',
];
function savedQuizDefaults() {
  const saved = hwGet(QUIZ_DEFAULTS_KEY, null);
  if (!saved || typeof saved !== 'object') return {};
  const out = {};
  for (const key of QUIZ_DEFAULT_FIELDS)
    if (key in saved && ['number', 'boolean', 'string'].includes(typeof saved[key])) out[key] = saved[key];
  if (typeof saved.adhdMode === 'boolean' && !('masteryMode' in out)) out.masteryMode = saved.adhdMode; // saved before the rename
  if (saved.game && typeof saved.game === 'object' && typeof parseGame === 'function') {
    try {
      out.game = parseGame(saved.game.meta || {});
    } catch {
      /* ignore a broken rule */
    }
  }
  return out;
}
const blankModel = () => ({
  title: '',
  description: '',
  seconds: 20,
  shuffle: false,
  shuffleOptions: false,
  countdown: 0,
  pause: 0,
  animation: '',
  design: '',
  examMinutes: 0,
  examPool: 'precise',
  examMix: [...EXAM_DEFAULT_MIX],
  exam: parseExamConfig({}),
  pick: 0,
  revealEnd: false,
  masteryMode: false,
  redemption: false,
  ...savedQuizDefaults(),
  questions: [newQuestion()],
});
const modelFromQuiz = (quiz, draft = false) => {
  const un = text => (draft && text === '___' ? '' : text);
  return {
    title: draft && (quiz.title === 'Untitled draft' || quiz.title === 'Untitled quiz') ? '' : quiz.title,
    description: quiz.description,
    seconds: quiz.secondsPerQuestion,
    shuffle: Boolean(quiz.shuffleQuestions),
    shuffleOptions: Boolean(quiz.shuffleOptions),
    countdown: quiz.countdownSeconds || 0,
    pause: quiz.breakSeconds || 0,
    animation: quiz.animation || '',
    design: quiz.design || '',
    examMinutes: quiz.examMinutes || 0,
    examPool: examPoolMode(quiz.examPool),
    examMix: parseExamMix(quiz.examMix),
    exam: parseExamConfig(quiz.exam || {}),
    pick: quiz.pickQuestions || 0,
    revealEnd: Boolean(quiz.revealEnd),
    masteryMode: Boolean(quiz.masteryMode),
    redemption: Boolean(quiz.redemption),
    game: quiz.game,
    questions: quiz.questions.map(q =>
      isSpecial(q)
        ? {
            kind: q.kind,
            body: qkLines(q).slice(1).join('\n'),
            prompt: un(q.prompt),
            options: ['', '', '', ''],
            correct: [0],
            accepted: [],
            explanation: q.explanation,
            topic: q.topic || '',
            image: q.image ? { id: q.image.id, alt: q.image.alt } : null,
          }
        : {
            kind: isText(q) ? 'text' : undefined,
            accepted: (q.accepted || []).filter(text => !(draft && text === '___')),
            prompt: un(q.prompt),
            options: isText(q) ? ['', '', '', ''] : q.options.map(un),
            correct: isText(q) ? [0] : [...correctOf(q)],
            explanation: q.explanation,
            topic: q.topic || '',
            image: q.image ? { id: q.image.id, alt: q.image.alt } : null,
          }
    ),
  };
};

/* ---------- Other question types in the maker: one box with the answer lines, in the quiz file's own syntax ---------- */
const BUILDER_KINDS = [
  'choice',
  'truefalse',
  'text',
  'poll',
  'order',
  'match',
  'blanks',
  'groups',
  'open',
  'cloud',
  'hotspot',
];
const BUILDER_BODY_HELP = {
  poll: [
    '- Apple\n- Pear\n- Banana',
    'One choice per line, starting with "- ". No right answer: everyone votes and the class sees the bars.',
  ],
  order: [
    '- Mercury\n- Venus\n- Earth\n- Mars',
    'Write the items in the RIGHT order, one per line. Players get them mixed up and put them back in order.',
  ],
  match: [
    '- France = Paris\n- Italy = Rome\n- Japan = Tokyo',
    'One pair per line: left = right. Players see the right sides mixed up.',
  ],
  blanks: [
    '= H2O\n= NaCl | sodium chloride',
    'Put ___ (three underscores) in the question for each gap, then one "= answer" line per gap, in order. Several accepted answers: use |.',
  ],
  groups: [
    '> Groups: Mammal | Bird\n- Dog = Mammal\n- Eagle = Bird\n- Whale = Mammal',
    'First the groups, then each item = its group.',
  ],
  open: [
    '= A model answer for you (optional)',
    'Players write freely. In graded homework you mark each answer yourself. The model answer is never shown before the due date.',
  ],
  cloud: ['', 'Players send one or two words. The class sees a word cloud. No right answer.'],
  hotspot: [
    '',
    'Add a picture, then click on it where the right place is. Each click adds "= x, y, radius" (in % of the picture). Players tap the picture.',
  ],
};
// Reads the answer box back with the real parser, so the maker and the file always agree. Returns the parsed question or throws.
function builderSpecialParse(q, n) {
  const image = q.image ? `![${oneLine(q.image.alt).replace(/[[\]]/g, '')}](img:${q.image.id})\n` : '';
  const md = `---\ntitle: check\n---\n\n## ${oneLine(q.prompt) || 'Question'}\n${image}> Type: ${q.kind}\n${String(q.body || '').trim()}\n`;
  let parsed;
  try {
    parsed = parseMarkdownQuiz(md);
  } catch (error) {
    throw new Error(
      String(error.message)
        .replace(/\bQuestion 1\b/, `Question ${n}`)
        .replace(/\b(on )?line \d+:?\s*/i, '')
    );
  }
  if (!parsed.questions[0]) throw new Error(`Question ${n} could not be read.`);
  return parsed.questions[0];
}
function builderSetKind(q, kind) {
  const filled = (q.options || []).map(oneLine).filter(Boolean);
  if (kind === 'choice' || kind === 'text') {
    q.kind = kind === 'text' ? 'text' : undefined;
    delete q.body;
    q.accepted ||= [];
    return;
  }
  if (kind === 'truefalse') {
    q.kind = undefined;
    delete q.body;
    q.options = ['True', 'False'];
    q.correct = [0];
    return;
  }
  const was = q.kind;
  q.kind = kind;
  // Carry the options over where they mean the same thing; otherwise start from the example.
  if (!isSpecial({ kind: was }) || !oneLine(q.body))
    q.body =
      (kind === 'poll' || kind === 'order') && filled.length >= 2
        ? filled.map(o => `- ${o}`).join('\n')
        : BUILDER_BODY_HELP[kind][0];
  if (kind === 'blanks' && !qkBlankCount(q.prompt)) q.prompt = `${oneLine(q.prompt) || 'Water is ___'}`;
}

function builderHasContent() {
  const b = state.builder;
  return Boolean(
    b &&
    (oneLine(b.title) ||
      b.questions.some(
        q =>
          q.image ||
          oneLine(q.prompt) ||
          oneLine(q.explanation) ||
          (q.kind === 'text' ? (q.accepted || []).length : q.options.some(option => oneLine(option)))
      ))
  );
}
const draftExists = () => (state.mode === 'build' ? builderHasContent() : Boolean($('#markdownInput').value.trim()));

function renderBuilder() {
  const b = state.builder;
  $('#bTitle').value = b.title;
  const select = $('#bSeconds');
  if (![...select.options].some(option => Number(option.value) === b.seconds))
    select.add(new Option(`${b.seconds} seconds`, String(b.seconds)));
  select.value = String(b.seconds);
  for (const [id, value, unit] of [
    ['#bCountdown', b.countdown, 'seconds'],
    ['#bPause', b.pause, 'seconds'],
  ]) {
    const box = $(id);
    if (![...box.options].some(option => Number(option.value) === value))
      box.add(new Option(`${value} ${unit}`, String(value)));
    box.value = String(value);
  }
  // Animation choices come from the bundled animation packs; a name the app does not know stays selectable so it is not lost on save.
  const animation = $('#bAnimation');
  const names =
    typeof BUNDLED === 'undefined'
      ? []
      : BUNDLED.filter(pack => pack.kind === 'motion').map(pack => pack.name.toLowerCase());
  if (b.animation && !names.includes(b.animation)) names.push(b.animation);
  animation.length = 1;
  names.forEach(name => animation.add(new Option(name.charAt(0).toUpperCase() + name.slice(1), name)));
  animation.value = b.animation || '';
  if ($('#bDesign')) $('#bDesign').value = b.design || '';
  const examBox = $('#bExamMinutes');
  if (examBox) {
    const minutes = Number(b.examMinutes) || 0;
    if (![...examBox.options].some(option => Number(option.value) === minutes))
      examBox.add(new Option(`${minutes} minutes`, String(minutes)));
    examBox.value = String(minutes);
  }
  syncExamPoolUI();
  if ($('#bShuffleQ')) $('#bShuffleQ').checked = Boolean(b.shuffle);
  if ($('#bPick')) {
    $('#bPick').value = b.pick ? String(b.pick) : '';
    syncPickNote();
  }
  if ($('#bRevealEnd')) $('#bRevealEnd').checked = Boolean(b.revealEnd);
  if ($('#bMasteryMode')) $('#bMasteryMode').checked = Boolean(b.masteryMode);
  if ($('#bRedemption')) $('#bRedemption').checked = Boolean(b.redemption);
  if ($('#bShuffleO')) $('#bShuffleO').checked = Boolean(b.shuffleOptions);
  state.bqCur = Math.max(0, Math.min(b.questions.length - 1, Number(state.bqCur) || 0));
  $('#builderQuestions').innerHTML = b.questions
    .map(
      (q, i) => `
    <article class="bq${i === state.bqCur ? ' is-current' : ''}" data-q="${i}" aria-label="Question ${i + 1}">
      <div class="bq-head"><strong>Question ${i + 1}</strong>
        <div class="bq-tools">
          <select class="bq-kind" data-f="kind" aria-label="Question ${i + 1} type">${BUILDER_KINDS.map(k => `<option value="${k}"${(isSpecial(q) ? q.kind : q.kind === 'text' ? 'text' : 'choice') === k ? ' selected' : ''}>${escapeHTML(QK_LABEL[k])}</option>`).join('')}</select>
          <button class="icon-button bq-icon" data-bq="up" ${i === 0 ? 'disabled' : ''} aria-label="Move question ${i + 1} up" title="Move up">${ico('up')}</button>
          <button class="icon-button bq-icon" data-bq="down" ${i === b.questions.length - 1 ? 'disabled' : ''} aria-label="Move question ${i + 1} down" title="Move down">${ico('down')}</button>
          <button class="icon-button bq-icon" data-bq="dup" aria-label="Duplicate question ${i + 1}" title="Duplicate">${ico('copy')}</button>
          <button class="icon-button bq-icon" data-bq="del" aria-label="Delete question ${i + 1}" title="Delete">${ico('trash')}</button>
        </div>
      </div>
      <input class="bq-prompt" data-f="prompt" value="${escapeHTML(q.prompt)}" placeholder="Type your question here" maxlength="300" aria-label="Question ${i + 1} text">
      ${
        q.image
          ? `<div class="bq-media">${mediaHTML(q.image, 'Not found on this device.')}<div class="bq-media-side"><input data-f="alt" value="${escapeHTML(q.image.alt)}" placeholder="Describe it (for screen readers)" maxlength="120" aria-label="Image description for question ${i + 1}"><span class="bq-note" data-media-note="${escapeHTML(q.image.id)}"></span><button class="small-button" data-bq="rmimg">Remove</button></div></div>`
          : `<div class="bq-media"><button class="small-button bq-addimg" data-bq="addimg">${ico('image', 'ico-s')} Picture, sound or video</button><button class="small-button bq-addimg" data-bq="piclib">${ico('shapes', 'ico-s')} Picture library</button>${builderCanRecord() ? `<button class="small-button bq-addimg" data-bq="record">${ico('mic', 'ico-s')} Record sound</button>` : ''}<span class="bq-note">Pictures, sounds (MP3, M4A, WAV) or short videos (MP4, WebM) up to 15 MB. Kept on this device.</span></div>`
      }
      ${
        isSpecial(q)
          ? `<div class="bq-note">${escapeHTML(BUILDER_BODY_HELP[q.kind][1])}</div>
      <textarea class="bq-accepted bq-body" data-f="body" rows="${Math.min(10, Math.max(3, String(q.body || '').split('\n').length + 1))}" maxlength="4000" spellcheck="false" placeholder="${escapeHTML(BUILDER_BODY_HELP[q.kind][0])}" aria-label="Answers for question ${i + 1}">${escapeHTML(q.body || '')}</textarea>
      <div class="bq-note" data-body-check aria-live="polite">${builderBodyCheck(q, i)}</div>`
          : `<div class="bq-note" data-mode-hint aria-live="polite">${modeHintText(q)}</div>
      ${
        q.kind === 'text'
          ? `<textarea class="bq-accepted" data-f="accepted" rows="2" maxlength="1700" placeholder="Accepted answer (one per line, e.g. photosynthesis)" aria-label="Accepted answers for question ${i + 1}">${escapeHTML(q.acceptedRaw ?? (q.accepted || []).join('\n'))}</textarea>`
          : `<div class="bq-opts-grid">${q.options.map((option, j) => `<div class="bq-opt${dupSetOf(q).has(j) ? ' dup' : ''}" data-k="${j % 6}"><input type="checkbox" data-f="correct" data-j="${j}" ${q.correct.includes(j) ? 'checked' : ''} aria-label="Option ${LETTERS[j]} is correct"><span class="letter">${LETTERS[j]}</span><input data-f="opt" data-j="${j}" value="${escapeHTML(option)}" placeholder="Option ${LETTERS[j]}" maxlength="200" aria-label="Option ${LETTERS[j]}" aria-invalid="${dupSetOf(q).has(j)}"><button class="small-button" data-bq="rmopt" data-j="${j}" ${q.options.length <= 2 ? 'disabled' : ''} aria-label="Remove option ${LETTERS[j]}">×</button></div>`).join('')}</div>
      <div class="bq-dup" data-dup-note aria-live="polite"${dupMessage(q) ? '' : ' hidden'}>${dupMessage(q) ? `${ico('x')}<span><strong>Duplicate options.</strong> ${escapeHTML(dupMessage(q))}</span>` : ''}</div>
      ${q.options.length < MAX_OPTIONS ? '<div><button class="small-button" data-bq="addopt">+ Add answer</button></div>' : ''}`
      }`
      }
      <details class="bq-extra"${q.topic || q.explanation ? ' open' : ''}><summary>Topic and explanation <span class="muted">(optional)</span></summary>
        <div class="bq-extra-grid">
          <input data-f="topic" value="${escapeHTML(q.topic || '')}" placeholder="Topic, e.g. Cardio" maxlength="40" aria-label="Topic for question ${i + 1}">
          <input data-f="explanation" value="${escapeHTML(q.explanation)}" placeholder="Explanation shown after answering" maxlength="300" aria-label="Explanation for question ${i + 1}">
        </div>
      </details>
    </article>`
    )
    .join('');
  $('#builderCount').textContent = `${b.questions.length} of 200`;
  renderBuilderRail();
  syncBuilderView();
  hydrateMedia($('#builderQuestions'));
  builderDrawSpots();
}

// Tap-on-the-picture questions: the right places are drawn on the maker's picture; clicking adds one.
function builderDrawSpots() {
  (state.builder?.questions || []).forEach((q, i) => {
    if (q.kind !== 'hotspot' || !q.image) return;
    const card = $(`.bq[data-q="${i}"]`);
    const draw = img => {
      img.parentElement.classList.add('qk-hot');
      $$('.qk-spot', img.parentElement).forEach(el => el.remove());
      String(q.body || '')
        .split('\n')
        .map(line => line.match(/^\s*=\s*([\d.]+)[\s,;]+([\d.]+)(?:[\s,;]+([\d.]+))?/))
        .filter(Boolean)
        .forEach(m => {
          const [x, y, r] = [Number(m[1]), Number(m[2]), Number(m[3] || 8)];
          img.parentElement.insertAdjacentHTML(
            'beforeend',
            `<span class="qk-spot" style="left:${(img.offsetLeft + (x / 100) * img.offsetWidth).toFixed(1)}px;top:${(img.offsetTop + (y / 100) * img.offsetHeight).toFixed(1)}px;width:${((2 * r) / 100) * img.offsetWidth}px;height:${((2 * r) / 100) * img.offsetWidth}px"></span>`
          );
        });
    };
    const wait = (tries = 0) => {
      const img = card && $('.bq-media img', card);
      if (img && img.complete && img.naturalWidth) draw(img);
      else if (img) img.addEventListener('load', () => draw(img), { once: true });
      else if (tries < 20) window.setTimeout(() => wait(tries + 1), 100); // the picture is still being read from this device
    };
    wait();
  });
}

/* ---------- Question list on the left: one question is edited at a time ---------- */
function builderBodyCheck(q, i) {
  try {
    builderSpecialParse(q, i + 1);
    return '';
  } catch (error) {
    const text = error.message.replace(/^Question \d+:\s*/, '');
    return `${ico('x', 'ico-s')} ${escapeHTML(text.charAt(0).toUpperCase() + text.slice(1))}`;
  }
}
function builderRailMeta(q) {
  if (isSpecial(q)) return QK_LABEL[q.kind];
  if (q.kind === 'text') return 'Type the answer';
  const right = (q.correct || []).length;
  return `${q.options.length} answers${right > 1 ? ` · ${right} right` : ''}`;
}

function renderBuilderRail() {
  const rail = $('#builderRail');
  if (!rail) return;
  const b = state.builder;
  rail.innerHTML = b.questions
    .map(
      (
        q,
        i
      ) => `<li><button type="button" class="mk-rail-item${i === state.bqCur ? ' is-current' : ''}" data-go="${i}" aria-current="${i === state.bqCur ? 'true' : 'false'}">
      <span class="mk-rail-num">${i + 1}</span>
      <span class="mk-rail-text"><span class="mk-rail-prompt${oneLine(q.prompt) ? '' : ' is-empty'}">${escapeHTML(oneLine(q.prompt) || 'Empty question')}</span><span class="mk-rail-meta">${escapeHTML(builderRailMeta(q))}</span></span>
    </button></li>`
    )
    .join('');
}

// "All questions" lists every card for proofreading; "One at a time" shows only the chosen one. Remembered in this browser.
const builderShowAll = () => localStorage.getItem('skimquiz-maker-view') === 'all';
function syncBuilderView() {
  const all = builderShowAll();
  $('#builderQuestions')?.classList.toggle('show-all', all);
  $$('[data-mk-view]').forEach(button =>
    button.setAttribute('aria-pressed', String((button.dataset.mkView === 'all') === all))
  );
}

// Shows question i in the editor without rebuilding it, so typing, focus and pictures stay as they are.
function builderGo(i, focus = false) {
  const count = state.builder.questions.length;
  state.bqCur = Math.max(0, Math.min(count - 1, i));
  if (builderShowAll()) $(`.bq[data-q="${state.bqCur}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  $$('#builderQuestions .bq').forEach(card =>
    card.classList.toggle('is-current', Number(card.dataset.q) === state.bqCur)
  );
  $$('#builderRail .mk-rail-item').forEach(item => {
    const on = Number(item.dataset.go) === state.bqCur;
    item.classList.toggle('is-current', on);
    item.setAttribute('aria-current', String(on));
  });
  $('#builderRail .is-current')?.scrollIntoView({ block: 'nearest' });
  if (focus) $(`.bq[data-q="${state.bqCur}"] [data-f="prompt"]`)?.focus();
}

function updateRailItem(i) {
  const q = state.builder.questions[i];
  const item = $(`#builderRail [data-go="${i}"]`);
  if (!q || !item) return;
  const prompt = item.querySelector('.mk-rail-prompt');
  prompt.textContent = oneLine(q.prompt) || 'Empty question';
  prompt.classList.toggle('is-empty', !oneLine(q.prompt));
  item.querySelector('.mk-rail-meta').textContent = builderRailMeta(q);
}

function builderInput(event) {
  const field = event.target.dataset.f;
  const card = event.target.closest('.bq');
  if (!field || !card) return;
  const q = state.builder.questions[Number(card.dataset.q)];
  const j = Number(event.target.dataset.j);
  if (field === 'kind') {
    builderSetKind(q, event.target.value);
    renderBuilder();
    $(`.bq[data-q="${card.dataset.q}"] [data-f="${isSpecial(q) ? 'body' : 'kind'}"]`)?.focus();
    return;
  }
  if (field === 'body') {
    q.body = event.target.value;
    const note = $('[data-body-check]', card);
    if (note) note.innerHTML = builderBodyCheck(q, Number(card.dataset.q));
    if (q.kind === 'hotspot') builderDrawSpots();
    updateRailItem(Number(card.dataset.q));
    return;
  }
  if (field === 'prompt') q.prompt = event.target.value;
  else if (field === 'opt') {
    q.options[j] = event.target.value;
    markDuplicates(card, q);
  } else if (field === 'topic') q.topic = event.target.value;
  else if (field === 'explanation') q.explanation = event.target.value;
  else if (field === 'accepted') {
    q.acceptedRaw = event.target.value;
    q.accepted = [
      ...new Set(
        event.target.value
          .split(/\r?\n/)
          .map(line => oneLine(line).replace(/\|/g, '/').slice(0, 160))
          .filter(Boolean)
      ),
    ];
  } else if (field === 'alt' && q.image) q.image = { ...q.image, alt: event.target.value };
  else if (field === 'correct') {
    const picked = new Set(q.correct);
    if (event.target.checked) picked.add(j);
    else picked.delete(j);
    if (!picked.size) {
      event.target.checked = true;
      markMode(card, q, true);
      return;
    } // at least one correct answer stays ticked
    q.correct = [...picked].sort((a, b) => a - b);
    markMode(card, q);
  }
  if (field === 'prompt' && isSpecial(q)) {
    const note = $('[data-body-check]', card);
    if (note) note.innerHTML = builderBodyCheck(q, Number(card.dataset.q));
  }
  if (field === 'prompt' || field === 'correct') updateRailItem(Number(card.dataset.q));
}

function builderClick(event) {
  const card = event.target.closest('.bq');
  const picture = event.target.closest('.bq-media img');
  if (picture && card) {
    const q = state.builder.questions[Number(card.dataset.q)];
    if (q.kind === 'hotspot') {
      const box = picture.getBoundingClientRect();
      const x = Math.round((1000 * (event.clientX - box.left)) / box.width) / 10;
      const y = Math.round((1000 * (event.clientY - box.top)) / box.height) / 10;
      const lines = String(q.body || '')
        .split('\n')
        .filter(line => line.trim());
      if (lines.filter(line => /^\s*=/.test(line)).length >= 5)
        return toast('Up to 5 right places per picture.', 'error');
      q.body = [...lines, `= ${x}, ${y}, 8`].join('\n');
      renderBuilder();
      return;
    }
  }
  const button = event.target.closest('[data-bq]');
  if (!button || !card || button.disabled) return;
  const b = state.builder;
  const i = Number(card.dataset.q);
  const q = b.questions[i];
  const action = button.dataset.bq;
  let focus = '';
  if (action === 'addimg') {
    pickImage({ mode: 'build', index: i });
    return;
  }
  if (action === 'record') {
    recordSound(i);
    return;
  }
  if (action === 'piclib') {
    ensurePictures()
      .then(() => openPictureLibrary(data => builderUseMedia(i, data)))
      .catch(error => toast(error.message, 'error'));
    return;
  }
  if (action === 'del') {
    if (b.questions.length === 1) b.questions[0] = newQuestion();
    else b.questions.splice(i, 1);
    state.bqCur = Math.min(i, b.questions.length - 1);
    focus = `.bq[data-q="${Math.min(i, b.questions.length - 1)}"] [data-f="prompt"]`;
  } else if (action === 'dup') {
    if (b.questions.length >= 200) return toast('A quiz can contain up to 200 questions.', 'error');
    b.questions.splice(i + 1, 0, {
      ...q,
      options: [...q.options],
      accepted: [...(q.accepted || [])],
      correct: [...q.correct],
      image: q.image ? { ...q.image } : null,
    });
    state.bqCur = i + 1;
    focus = `.bq[data-q="${i + 1}"] [data-f="prompt"]`;
  } else if (action === 'rmimg') {
    q.image = null;
  } else if (action === 'up' && i > 0) {
    [b.questions[i - 1], b.questions[i]] = [b.questions[i], b.questions[i - 1]];
    state.bqCur = i - 1;
    focus = `.bq[data-q="${i - 1}"] [data-bq="${i - 1 === 0 ? 'down' : 'up'}"]`;
  } else if (action === 'down' && i < b.questions.length - 1) {
    [b.questions[i + 1], b.questions[i]] = [b.questions[i], b.questions[i + 1]];
    state.bqCur = i + 1;
    focus = `.bq[data-q="${i + 1}"] [data-bq="${i + 1 === b.questions.length - 1 ? 'up' : 'down'}"]`;
  } else if (action === 'addopt' && q.options.length < MAX_OPTIONS) {
    q.options.push('');
    focus = `.bq[data-q="${i}"] [data-f="opt"][data-j="${q.options.length - 1}"]`;
  } else if (action === 'rmopt' && q.options.length > 2) {
    const j = Number(button.dataset.j);
    q.options.splice(j, 1);
    q.correct = q.correct.filter(index => index !== j).map(index => (index > j ? index - 1 : index));
    if (!q.correct.length) q.correct = [0];
  }
  renderBuilder();
  if (focus) $(focus)?.focus();
}

// Puts a picture made in the picture library, or a recorded sound, on a question.
async function builderUseMedia(i, data) {
  try {
    const id = await saveMedia(data);
    const q = state.builder?.questions[i];
    if (!q) return;
    q.image = { id, alt: q.image?.alt || '' };
    state.dirty = true;
    renderBuilder();
  } catch (error) {
    toast(error.message, 'error');
  }
}

/* ---------- Recording a sound with the microphone (stays on this device until the quiz is shared) ---------- */
const builderCanRecord = () =>
  typeof MediaRecorder === 'function' && Boolean(navigator.mediaDevices?.getUserMedia) && window.isSecureContext;
const RECORD_MAX_MS = 3 * 60 * 1000;
async function recordSound(i) {
  $('#recordDialog')?.remove();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    toast('The microphone is blocked. Allow it in the browser’s site settings and try again.', 'error');
    return;
  }
  const type =
    ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find(t => MediaRecorder.isTypeSupported?.(t)) ||
    '';
  const recorder = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 64000 } : {});
  const chunks = [];
  const box = document.createElement('div');
  box.id = 'recordDialog';
  box.className = 'print-dialog';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', 'Record a sound');
  box.innerHTML = `<div class="panel print-dialog-card"><h2>Record a sound</h2><p class="muted">Up to 3 minutes. Speak close to the microphone.</p><p class="record-time" aria-live="polite">0:00</p><div class="actions"><button class="button" type="button" data-rec="cancel">Cancel</button><button class="button button-primary" type="button" data-rec="stop">Stop and use it</button></div></div>`;
  document.body.append(box);
  const started = Date.now();
  const clock = window.setInterval(() => {
    const s = Math.floor((Date.now() - started) / 1000);
    const el = $('.record-time', box);
    if (el) el.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    if (Date.now() - started >= RECORD_MAX_MS && recorder.state === 'recording') recorder.stop();
  }, 250);
  let keep = false;
  const finish = () => {
    window.clearInterval(clock);
    stream.getTracks().forEach(t => t.stop());
    box.remove();
  };
  recorder.ondataavailable = event => {
    if (event.data?.size) chunks.push(event.data);
  };
  recorder.onstop = async () => {
    finish();
    if (!keep || !chunks.length) return;
    const blob = new Blob(chunks, { type: (recorder.mimeType || type || 'audio/webm').split(';')[0] });
    try {
      await builderUseMedia(
        i,
        await prepareSound(
          new File(
            [blob],
            `recording.${blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm'}`,
            { type: blob.type }
          )
        )
      );
      toast('Sound added.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
  };
  box.addEventListener('click', event => {
    const action = event.target.closest('[data-rec]')?.dataset.rec;
    if (!action) return;
    keep = action === 'stop';
    if (recorder.state === 'recording') recorder.stop();
    else finish();
  });
  recorder.start(1000);
}

/* Picks an image for a builder question, or inserts one into the text editor on the line below the cursor. */
function pickImage(target) {
  if (target.mode === 'text') {
    const text = $('#markdownInput').value;
    if (text.trim() && !looksMarkdown(text))
      return toast(
        'Images need the Markdown format (## headings). Use the Builder, or switch this quiz to Markdown first.',
        'error'
      );
  }
  state.imageTarget = target;
  $('#imageInput').click();
}

async function attachImage(file) {
  const target = state.imageTarget;
  state.imageTarget = null;
  if (!target || !file) return;
  try {
    const id = await saveMedia(await prepareImage(file));
    state.dirty = true;
    if (target.mode === 'build') {
      const question = state.builder?.questions[target.index];
      if (!question) return;
      question.image = { id, alt: '' };
      renderBuilder();
    } else {
      const box = $('#markdownInput');
      const text = box.value;
      const lineEnd = text.indexOf('\n', box.selectionStart);
      let position = lineEnd < 0 ? text.length : lineEnd + 1;
      const first = text.search(/^##\s/m);
      if (first >= 0 && position <= first) {
        const end = text.indexOf('\n', first);
        position = end < 0 ? text.length : end + 1;
      }
      const lead = position === text.length && text && !text.endsWith('\n') ? '\n' : '';
      box.value = `${text.slice(0, position)}${lead}![](img:${id})\n${text.slice(position)}`;
      renderPreview();
    }
    toast(
      /^data:audio/.test(mediaCache.get(id) || '') || mediaKinds.get(id) === 'audio'
        ? 'Sound added.'
        : mediaKinds.get(id) === 'video'
          ? 'Video added.'
          : 'Image added.',
      'success'
    );
  } catch (error) {
    toast(error.message, 'error');
  }
}

function builderGate() {
  if (state.mode !== 'build' || !state.builder) return true;
  const b = state.builder;
  const fail = (message, selector) => {
    setMessage('#editorMessage', message, 'error');
    toast(message, 'error');
    const index = String(selector).match(/data-q="(\d+)"/);
    if (index && state.mode === 'build') builderGo(Number(index[1])); // the problem may be on a question that is not on screen
    $(selector)?.focus();
    return false;
  };
  for (let i = 0; i < b.questions.length; i += 1) {
    const q = b.questions[i];
    if (!oneLine(q.prompt))
      return fail(
        `Question ${i + 1} is empty. Type the question or delete it.`,
        `.bq[data-q="${i}"] [data-f="prompt"]`
      );
    if (isSpecial(q)) {
      try {
        builderSpecialParse(q, i + 1);
      } catch (error) {
        return fail(error.message, `.bq[data-q="${i}"] [data-f="body"]`);
      }
      continue;
    }
    if (q.kind === 'text') {
      if (!(q.accepted || []).length)
        return fail(`Question ${i + 1}: type at least one accepted answer.`, `.bq[data-q="${i}"] [data-f="accepted"]`);
      if (q.accepted.length > MAX_ACCEPTED)
        return fail(
          `Question ${i + 1}: up to ${MAX_ACCEPTED} accepted answers.`,
          `.bq[data-q="${i}"] [data-f="accepted"]`
        );
      continue;
    }
    for (let j = 0; j < q.options.length; j += 1) {
      if (!oneLine(q.options[j]))
        return fail(
          `Question ${i + 1}: option ${LETTERS[j]} is empty. Fill it in or remove it.`,
          `.bq[data-q="${i}"] [data-f="opt"][data-j="${j}"]`
        );
    }
    const same = duplicateOptions(q.options);
    if (same.length)
      return fail(`Question ${i + 1}: ${dupMessage(q)}`, `.bq[data-q="${i}"] [data-f="opt"][data-j="${same[0][1]}"]`);
    if (!q.correct.length)
      return fail(`Question ${i + 1}: tick at least one correct answer.`, `.bq[data-q="${i}"] [data-f="correct"]`);
  }
  $('#markdownInput').value = serializeMarkdown(b);
  return true;
}

function setMode(mode) {
  state.mode = mode;
  $('#builderPane').hidden = mode !== 'build';
  $('#textPane').hidden = mode !== 'text';
  // The .md source stays out of sight until this one button opens it (and closes it again).
  $('#mdToggle').textContent = mode === 'text' ? 'Back to builder' : 'Edit as text';
  $('#bTitleWrap').hidden = mode !== 'build';
  $('#bSecondsWrap').hidden = mode !== 'build';
  $('#mkTextTitle').hidden = mode === 'build';
  $('#mdToggle').setAttribute('aria-pressed', String(mode === 'text'));
  syncEditorType(mode === 'build' ? 'quiz' : rawContentType($('#markdownInput').value));
  if (mode === 'build') renderBuilder();
  else renderPreview();
}

async function switchToBuilder() {
  state.bqCur = 0;
  let source = $('#markdownInput').value;
  try {
    source = await absorbInlineImages(source);
  } catch (error) {
    toast(error.message, 'error');
    return;
  }
  $('#markdownInput').value = source;
  if (rawContentType(source) !== 'quiz') {
    const message = 'The builder is for quizzes. Lessons, passages and flashcards are written as text.';
    setMessage('#editorMessage', message, 'error');
    toast(message, 'error');
    return;
  }
  try {
    state.builder = source.trim() ? modelFromQuiz(parseMarkdownQuiz(source)) : blankModel();
  } catch (error) {
    setMessage('#editorMessage', `${error.message} Fix it here first.`, 'error');
    toast(error.message, 'error');
    return;
  }
  setMessage('#editorMessage', '');
  setMode('build');
}

function switchToText() {
  if (state.mode === 'build') {
    // An untouched builder has nothing to write out, so "Show .md" simply opens an empty file instead of complaining about the blank question.
    if (builderHasContent()) {
      if (!builderGate()) return;
    } else $('#markdownInput').value = '';
  }
  setMessage('#editorMessage', '');
  setMode('text');
}

function loadEditor(source, fileName, preferBuilder, isDraft = false) {
  state.bqCur = 0;
  $('#markdownInput').value = source;
  $('#editorFileName').textContent = fileName;
  setMessage('#editorMessage', '');
  if (rawContentType(source) !== 'quiz') preferBuilder = false; // lessons, passages and flashcards are edited as text
  let model = null;
  if (preferBuilder) {
    try {
      model = source.trim() ? modelFromQuiz(parseMarkdownQuiz(source), isDraft) : blankModel();
    } catch (error) {
      model = null;
      setMessage('#editorMessage', `${error.message} It opened as text so you can fix it.`, 'error');
    }
  }
  if (model) {
    state.builder = model;
    setMode('build');
  } else setMode('text');
  state.dirty = false;
  showMake(true);
}

function resetWorkingDraft() {
  state.builder = blankModel();
  state.mode = 'build';
  state.editingId = null;
  state.dirty = false;
  $('#markdownInput').value = '';
  $('#builderQuestions')?.replaceChildren();
  $('#previewBody')?.replaceChildren();
  if (typeof releaseIdleMedia === 'function') releaseIdleMedia();
}

/* Saves whatever is in the editor as a .md record. A complete quiz is saved normally; an unfinished one is flagged as a draft
   (blank text is stored as ___ so nothing is invented, and it turns back into empty fields when reopened). */
async function saveDraft() {
  const b = state.builder;
  const building = state.mode === 'build' && b;
  let raw;
  let draft = false;
  if (building) {
    const typedOk = q => q.kind === 'text' && (q.accepted || []).length > 0;
    const filled = b.questions.filter(
      q =>
        q.image ||
        oneLine(q.prompt) ||
        oneLine(q.explanation) ||
        typedOk(q) ||
        (isSpecial(q) && oneLine(q.body)) ||
        (q.kind !== 'text' && q.options.some(oneLine))
    );
    const complete =
      filled.length > 0 &&
      filled.length === b.questions.length &&
      filled.every(
        q =>
          oneLine(q.prompt) &&
          (isSpecial(q) ? !builderBodyCheck(q, 0) : q.kind === 'text' ? typedOk(q) : q.options.every(oneLine))
      );
    const blank = value => oneLine(value) || '___';
    raw = serializeMarkdown({
      ...b,
      questions: complete
        ? b.questions
        : filled.map(q => ({
            ...q,
            prompt: blank(q.prompt),
            options: q.options.map(blank),
            accepted: (q.accepted || []).length ? q.accepted : ['___'],
          })),
    });
    draft = !complete;
  } else raw = await absorbInlineImages($('#markdownInput').value).catch(() => $('#markdownInput').value);
  let parsed = null;
  try {
    parsed = parseMarkdownQuiz(raw);
  } catch {
    draft = true;
  }
  const rawTitle = oneLine(building ? b.title : raw.match(/^title\s*:\s*(.+)$/im)?.[1] || '').replace(
    /^["']|["']$/g,
    ''
  );
  const record = {
    id: state.editingId || makeId(),
    title: rawTitle || (draft ? 'Untitled draft' : parsed?.title || 'Untitled quiz'),
    description: parsed?.description || '',
    type: parsed ? parsed.type : rawContentType(raw),
    questionCount: parsed ? contentCount(parsed) : (raw.match(/^##\s+\S/gm) || []).length,
    secondsPerQuestion: parsed ? (parsed.secondsPerQuestion ?? 0) : building ? b.seconds : 20,
    raw,
    updatedAt: Date.now(),
    draft,
  };
  try {
    await saveQuizRecord(record);
    state.editingId = record.id;
    state.dirty = false;
    toast(draft ? 'Draft saved to your library as .md.' : 'Saved to your library.', 'success');
    return true;
  } catch (error) {
    toast(`Could not save the draft: ${error.message}`, 'error');
    return false;
  }
}

/* Runs next() after leaving the editor. Unsaved work always gets a Save draft / Don't save / Keep editing choice. */
function askLeave(next) {
  if (state.view !== 'make' || $('#makeEditor').hidden) {
    next();
    return;
  }
  const done = () => {
    resetWorkingDraft();
    next();
  };
  if (!(state.dirty && draftExists())) {
    done();
    return;
  }
  state.leave = done;
  const dialog = $('#leaveDialog');
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else if (window.confirm('Save this draft to your library?'))
    saveDraft().then(saved => {
      if (saved) done();
    });
  else done();
}

function editorBack() {
  askLeave(() => {
    if (state.editorReturn) {
      const target = state.editorReturn;
      state.editorReturn = null;
      setView(target);
    } else showMake(false);
  });
}

function showMake(editing) {
  $('#makeChooser').hidden = editing;
  $('#makeEditor').hidden = !editing;
  $('#makeContinue').hidden = editing || !draftExists();
  if (editing) {
    refreshRoomExpiry();
    refreshHomeworkDue();
    refreshHomeworkClasses();
  }
}

const FORMAT_FILES = {
  lesson: 'photosynthesis-lesson.md',
  passage: 'water-cycle-passage.md',
  flashcards: 'spanish-basics-flashcards.md',
  tickets: 'uni-exam-tickets.md',
  'uni-ticket': 'uni-ticket-defense.md',
};

async function pickMake(kind) {
  if (kind === 'import') {
    $('#fileInput').click();
    return;
  }
  if (kind === 'paste-import') {
    try {
      await ensureImport();
      openPasteImport();
    } catch (error) {
      toast(error.message, 'error');
    }
    return;
  }
  state.editingId = null;
  state.editorReturn = null;
  if (FORMAT_FILES[kind]) {
    loadEditor(await loadFormatSample(kind), FORMAT_FILES[kind], false);
    $('#markdownInput').focus();
    return;
  }
  if (kind === 'build') {
    loadEditor('', 'untitled-quiz.md', true);
    $('#bTitle').focus();
  } else if (kind === 'text') {
    loadEditor('', 'untitled-quiz.md', false);
    $('#markdownInput').focus();
  } else if (kind === 'example') loadEditor(EXAMPLE_MARKDOWN, 'quick-science-check.md', true);
  else if (kind === 'demo') {
    // A static file like the other samples (not in the offline shell): the picture and sound inside it go to this browser's store.
    try {
      const response = await fetch('/content/demo-every-question-type.md', { headers: { Accept: 'text/markdown' } });
      if (!response.ok) throw new Error('offline');
      loadEditor(await absorbInlineImages(await response.text()), 'demo-every-question-type.md', true);
      toast(
        'The demo has one question of each type. Save it to play it, host it live or give it as homework.',
        'success'
      );
    } catch {
      loadEditor(EXAMPLE_MARKDOWN, 'quick-science-check.md', true);
      toast('The demo needs the internet once. Here is a short example instead.', 'error');
    }
  } else if (kind === 'tf') loadEditor(TF_MARKDOWN, 'true-or-false.md', true);
}

/* ---------- Question bank ----------
   Every question in this browser's other saved quizzes, searchable by words, topic or quiz name; ticked ones are copied into the quiz
   being built (pictures included: they live in the shared picture store). Read from IndexedDB when opened; nothing is sent anywhere. */
async function questionBankItems() {
  const out = [];
  for (const meta of state.quizzes) {
    if (meta.type !== 'quiz' || meta.id === state.editingId) continue;
    let quiz;
    try {
      const record = await getQuizRecord(meta.id);
      quiz = parseMarkdownQuiz(record.raw);
    } catch {
      continue;
    }
    quiz.questions.forEach(q =>
      out.push({
        q,
        from: quiz.title,
        hay: `${q.prompt} ${q.topic || ''} ${quiz.title} ${isText(q) ? (q.accepted || []).join(' ') : (q.options || q.lefts || []).join(' ')}`.toLowerCase(),
      })
    );
  }
  return out;
}
async function openQuestionBank() {
  if (state.mode !== 'build' || !state.builder) return;
  $('#bankDialog')?.remove();
  const box = document.createElement('div');
  box.id = 'bankDialog';
  box.className = 'print-dialog';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-labelledby', 'bankTitle');
  box.innerHTML = `<div class="panel bank-card"><h2 id="bankTitle">Add questions from my other quizzes</h2>
    <input type="search" id="bankSearch" placeholder="Search words, topics or quiz names" aria-label="Search questions" style="width:100%">
    <p class="muted small" id="bankCount">Loading your quizzes…</p><ul class="bank-list" id="bankList"></ul>
    <div class="actions"><button class="button button-primary" type="button" id="bankAdd" disabled>Add questions</button><button class="button" type="button" id="bankClose">Cancel</button></div></div>`;
  document.body.append(box);
  const close = () => box.remove();
  $('#bankClose', box).addEventListener('click', close);
  box.addEventListener('click', event => {
    if (event.target === box) close();
  });
  box.addEventListener('keydown', event => {
    if (event.key === 'Escape') close();
  });
  const items = await questionBankItems();
  if (!box.isConnected) return;
  const picked = new Set();
  const room = () => 200 - state.builder.questions.filter(q => oneLine(q.prompt) || q.image).length;
  const sync = () => {
    const b = $('#bankAdd', box);
    b.disabled = !picked.size;
    b.textContent = picked.size ? `Add ${picked.size} question${picked.size === 1 ? '' : 's'}` : 'Add questions';
  };
  const render = () => {
    const words = ($('#bankSearch', box).value || '').toLowerCase().split(/\s+/).filter(Boolean);
    const shown = items.map((item, i) => ({ item, i })).filter(({ item }) => words.every(w => item.hay.includes(w)));
    $('#bankCount', box).textContent = items.length
      ? `${shown.length} of ${items.length} questions${shown.length > 150 ? ' (first 150 shown; search to narrow down)' : ''}`
      : 'No questions in your other saved quizzes yet.';
    $('#bankList', box).innerHTML = shown
      .slice(0, 150)
      .map(
        ({ item, i }) =>
          `<li><label><input type="checkbox" data-bank="${i}"${picked.has(i) ? ' checked' : ''}><span><strong translate="no">${richText(item.q.prompt)}</strong><span class="muted small"><span translate="no">${escapeHTML(item.from)}</span>${item.q.topic ? ` · ${escapeHTML(item.q.topic)}` : ''} · ${isText(item.q) ? 'typed answer' : `${item.q.options.length} options`}</span></span></label></li>`
      )
      .join('');
  };
  $('#bankSearch', box).addEventListener('input', render);
  $('#bankList', box).addEventListener('change', event => {
    const i = Number(event.target.dataset.bank);
    if (event.target.checked) picked.add(i);
    else picked.delete(i);
    sync();
  });
  $('#bankAdd', box).addEventListener('click', () => {
    if (picked.size > room()) {
      toast(`A quiz holds up to 200 questions. You can add ${Math.max(0, room())} more.`, 'error');
      return;
    }
    const b = state.builder;
    b.questions = b.questions.filter(
      q =>
        oneLine(q.prompt) ||
        q.image ||
        (q.kind === 'text' ? (q.accepted || []).length : q.options.some(o => oneLine(o)))
    ); // drop the empty starter question
    for (const i of [...picked].sort((x, y) => x - y)) {
      const q = items[i].q;
      if (isSpecial(q)) {
        b.questions.push({
          kind: q.kind,
          body: qkLines(q).slice(1).join('\n'),
          prompt: q.prompt,
          options: ['', '', '', ''],
          correct: [0],
          accepted: [],
          explanation: q.explanation || '',
          topic: q.topic || '',
          image: q.image ? { id: q.image.id, alt: q.image.alt } : null,
        });
        continue;
      }
      b.questions.push({
        kind: isText(q) ? 'text' : undefined,
        accepted: [...(q.accepted || [])],
        prompt: q.prompt,
        options: isText(q) ? ['', '', '', ''] : [...q.options],
        correct: isText(q) ? [0] : [...correctOf(q)],
        explanation: q.explanation || '',
        topic: q.topic || '',
        image: q.image ? { id: q.image.id, alt: q.image.alt } : null,
      });
    }
    if (!b.questions.length) b.questions.push(newQuestion());
    state.bqCur = b.questions.length - 1;
    state.dirty = true;
    renderBuilder();
    close();
    toast(`Added ${picked.size} question${picked.size === 1 ? '' : 's'}. Press Save to keep them.`, 'success');
  });
  render();
  $('#bankSearch', box).focus();
}
