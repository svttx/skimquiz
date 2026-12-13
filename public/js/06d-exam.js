/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* ---------- Exam design (quiz `design: exam` / `exam-night`) ----------
   Solo play and homework only, quiz type only. Supports:
   - Standard exam (whole-test timer, free navigation, bookmarks, reveal-at-end)
   - Precise (1/2/3-answer mix) or Random from pool + Smart Coverage (no-repeat / unseen-missed-review ratio) + Topic-quota blueprints
   - University / certification grading (points per answer type, partial credit, wrong-answer penalty, pass threshold, custom grade bands)
   - Confidence-weighted answers (Sure / Unsure / Guess + Confident Mistakes highlight)
   - Time-Bank (chess clock: +bonus / -penalty seconds) & Survival (lives) rules
   - Staged exam / sections (per-stage timer + optional stage lock)
   The look lives in /exam.css and is switched on with <html data-quiz-design="..."> only while the exam is on screen. */

const EXAM_POINTS = 1000;

function useQuizDesign(name) {
  const root = document.documentElement;
  if (!name) {
    delete root.dataset.quizDesign;
    return;
  }
  if (!document.getElementById('exam-design-css')) {
    // First exam of the visit: keep the stage hidden until the styles arrive (at most 1.5 s) so it never shows unstyled.
    const stage = $('#playStage');
    const show = () => {
      if (stage) stage.style.visibility = '';
    };
    if (stage) stage.style.visibility = 'hidden';
    const link = document.createElement('link');
    link.id = 'exam-design-css';
    link.rel = 'stylesheet';
    link.href = '/exam.css';
    link.addEventListener('load', show, { once: true });
    link.addEventListener('error', show, { once: true });
    window.setTimeout(show, 1500);
    document.head.append(link);
  }
  root.dataset.quizDesign = name;
}

const examClock = ms => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const two = n => String(n).padStart(2, '0');
  return `${two(Math.floor(total / 3600))}:${two(Math.floor((total % 3600) / 60))}:${two(total % 60)}`;
};
const examLimitMs = (quiz, count) =>
  quiz.examMinutes > 0 ? quiz.examMinutes * 60000 : quiz.secondsPerQuestion * count * 1000;
const examIco = name => `<svg class="ico" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const examFmtPts = value => (Number.isInteger(value) ? value.toLocaleString() : Number(value.toFixed(2)).toString());

// Static stars beside each exam question: one star per right answer (a typed-answer question has one).
function examStarsHTML(question) {
  const count = isText(question) ? 1 : correctOf(question).length;
  return `<span class="exam-stars" role="img" aria-label="${count === 1 ? '1 correct answer' : `${count} correct answers`}" title="${count === 1 ? '1 correct answer' : `${count} correct answers`}">${'<svg class="ico" aria-hidden="true"><use href="#i-star"/></svg>'.repeat(count)}</span>`;
}

function buildExamStages(rawStages, total) {
  if (!Array.isArray(rawStages) || !rawStages.length || !total) return [];
  const stages = [];
  let cursor = 0;
  for (let i = 0; i < rawStages.length && cursor < total; i += 1) {
    const spec = rawStages[i];
    const isLast = i === rawStages.length - 1;
    const end = isLast ? total : Math.min(total, cursor + spec.count);
    stages.push({ name: spec.name || `Stage ${i + 1}`, start: cursor, end, minutes: spec.minutes || 0 });
    cursor = end;
  }
  return stages.length > 1 || (stages.length === 1 && stages[0].minutes > 0) ? stages : [];
}

function examActiveRange(run) {
  const { exam } = run;
  if (!exam.stages.length || !exam.cfg.stageLock) return { start: 0, end: run.questions.length };
  const st = exam.stages[exam.stageIndex];
  return st ? { start: st.start, end: st.end } : { start: 0, end: run.questions.length };
}

const examAnsweredInRange = (run, start = 0, end = run.questions.length) => {
  let count = 0;
  for (let i = start; i < end; i += 1) if (run.exam.answers[i] !== null) count += 1;
  return count;
};

function examQuestionEval(question, answer, conf, cfg) {
  const ok = choiceOk(question, answer);
  const custom = Boolean(cfg.grading || cfg.confidence);
  if (!custom) {
    return { ok, earned: ok ? EXAM_POINTS : 0, max: EXAM_POINTS, partial: false, confidentMistake: false };
  }
  const basePts = cfg.grading ? (cfg.points[examAnswerBucket(question) - 1] ?? 1) : 1;
  let frac = ok ? 1 : 0;
  if (!ok && cfg.grading && cfg.partial && !isText(question) && question.multi && answer !== null) {
    const right = correctOf(question);
    const picks = choiceList(answer);
    const good = picks.filter(idx => right.includes(idx)).length;
    const bad = picks.length - good;
    frac = Math.max(0, (good - bad) / right.length);
  }
  let earned = 0;
  let max = basePts;
  if (cfg.confidence) {
    const c = conf || 'unsure';
    const [sOk, sBad, uOk, uBad, gOk, gBad] = cfg.confWeights;
    max = basePts * Math.max(sOk, uOk, gOk, 1);
    if (answer !== null) {
      if (frac > 0) earned = basePts * frac * (c === 'sure' ? sOk : c === 'guess' ? gOk : uOk);
      else earned = basePts * (c === 'sure' ? sBad : c === 'guess' ? gBad : uBad) - (cfg.grading ? cfg.penalty : 0);
    }
  } else if (answer !== null) {
    earned = frac > 0 ? basePts * frac : -cfg.penalty;
  }
  const confidentMistake = Boolean(cfg.confidence && answer !== null && !ok && (conf || 'unsure') === 'sure');
  return { ok, earned, max, partial: !ok && frac > 0, confidentMistake };
}

function examGradeLabel(pct, grades) {
  if (!Array.isArray(grades) || !grades.length) return '';
  const hit = grades.find(g => pct >= g.min);
  return hit ? hit.label : grades[grades.length - 1].label;
}

function examStartTimer(run) {
  stopLocalTimer();
  const { exam } = run;
  if (!exam.limit || !exam.endAt) return;
  tickSeconds(state, 'localTimer', exam.endAt, () => {
    if (state.localRun !== run || exam.finished) return false;
    const clock = $('#examClock');
    const left = exam.endAt - Date.now();
    if (clock?.isConnected) {
      clock.textContent = examClock(left);
      clock.classList.toggle('warning', left <= 60000);
    }
    if (left <= 0) {
      if (exam.stages.length && exam.stageIndex < exam.stages.length - 1) {
        examAdvanceStage(run, true);
        return false;
      }
      finishExam(true);
      return false;
    }
  });
}

function examAdvanceStage(run, timedOut = false) {
  const { exam } = run;
  const st = exam.stages[exam.stageIndex];
  if (!timedOut && st) {
    const missing = [];
    for (let i = st.start; i < st.end; i += 1) if (exam.answers[i] === null) missing.push(i);
    if (missing.length) {
      run.index = missing[0];
      exam.overview = false;
      exam.note = `${missing.length} question${missing.length === 1 ? ' is' : 's are'} not answered yet in this stage.`;
      renderExam('.exam-note');
      return;
    }
  }
  exam.stageIndex += 1;
  const next = exam.stages[exam.stageIndex];
  run.index = next.start;
  exam.overview = false;
  exam.note = timedOut ? `Stage time ended. Moved to ${next.name}.` : '';
  exam.limit = next.minutes > 0 ? next.minutes * 60000 : 0;
  exam.endAt = exam.limit ? Date.now() + exam.limit : 0;
  renderExam('.exam-question');
  examStartTimer(run);
}

function startExam(quiz, questions) {
  const cfg = parseExamConfig(quiz.exam || {});
  const run = {
    quiz,
    questions,
    index: 0,
    score: 0,
    correct: 0,
    answered: 0,
    startedAt: Date.now(),
    game: parseGame({}),
    armed: {},
  };
  const stages = cfg.rule === 'standard' ? buildExamStages(cfg.stages, questions.length) : [];
  let limit = 0;
  if (cfg.rule === 'timebank') limit = cfg.bankStart * 1000;
  else if (stages.length) limit = stages[0].minutes > 0 ? stages[0].minutes * 60000 : 0;
  else limit = examLimitMs(quiz, questions.length);
  run.exam = {
    cfg,
    answers: questions.map(() => null),
    conf: questions.map(() => 'unsure'),
    locked: questions.map(() => false),
    marked: new Set(),
    stages,
    stageIndex: 0,
    lives: cfg.lives,
    streak: 0,
    bestStreak: 0,
    lastDelta: '',
    feedback: '',
    limit,
    endAt: limit ? Date.now() + limit : 0,
    overview: false,
    note: '',
    finished: false,
    endReason: '',
    review: 0,
    reviewFilter: 'all',
  };
  state.localRun = run;
  setView('play');
  useQuizDesign(quiz.design);
  $('#playModeLabel').textContent =
    cfg.rule === 'survival' ? 'EXAM · SURVIVAL' : cfg.rule === 'timebank' ? 'EXAM · TIME-BANK' : 'EXAM';
  renderExam();
  examStartTimer(run);
}

function examInfoHTML(run) {
  const { quiz, exam } = run;
  const { cfg } = exam;
  const range = examActiveRange(run);
  const stage = exam.stages[exam.stageIndex];
  const limitText =
    cfg.rule === 'timebank'
      ? `${cfg.bankStart}s (+${cfg.bankBonus}s / -${cfg.bankPenalty}s)`
      : exam.limit
        ? `${Math.round(exam.limit / 60000) || '<1'} min`
        : 'No limit';
  const counts = [0, 0, 0];
  for (const question of run.questions) counts[examAnswerBucket(question) - 1] += 1;
  const poolText =
    quiz.examPool === 'random'
      ? `${run.questions.length} (random from pool)`
      : `${run.questions.length} (${counts[0]} × 1-ans, ${counts[1]} × 2-ans, ${counts[2]} × 3-ans)`;
  const ruleBadge =
    cfg.rule === 'survival'
      ? `<div class="exam-lives" aria-label="Lives remaining">Lives: <strong>${exam.lives} / ${cfg.lives}</strong> · Streak: <strong>${exam.streak}</strong></div>`
      : stage
        ? `<div>Stage ${exam.stageIndex + 1}/${exam.stages.length}: <strong translate="no">${escapeHTML(stage.name)}</strong></div>`
        : '';
  const showOverviewBtn = cfg.rule === 'standard';
  const answeredCount = examAnsweredInRange(run, range.start, range.end);
  const rangeTotal = range.end - range.start;
  return `<section class="exam-panel exam-info">
    <div class="exam-meta">
      <div>Quiz: <strong translate="no">${escapeHTML(quiz.title)}</strong></div>
      <div>Time limit: <strong>${limitText}</strong></div>
      <div>Questions: <strong>${poolText}</strong></div>
      ${ruleBadge}
    </div>
    <div class="exam-clock">
      <span class="exam-small">${exam.limit ? (stage ? `${escapeHTML(stage.name)} time left` : 'Time left') : 'No time limit'}</span>
      ${exam.limit ? `<span class="exam-time" id="examClock" role="timer">${examClock(exam.endAt - Date.now())}</span>` : ''}
      ${exam.lastDelta ? `<span class="exam-delta ${exam.lastDelta.startsWith('+') ? 'is-ok' : 'is-bad'}">${escapeHTML(exam.lastDelta)}</span>` : ''}
      ${cfg.rule === 'survival' ? `<span class="exam-small">Lives: <strong>${exam.lives} / ${cfg.lives}</strong></span>` : ''}
      <span class="exam-small">You answered <strong id="examCount">${answeredCount}</strong> of <strong>${rangeTotal}</strong></span>
      ${showOverviewBtn ? `<button class="exam-btn exam-btn-blue" type="button" data-exam="overview">${exam.overview ? 'Back to the question' : 'Show all questions'}</button>` : ''}
    </div>
  </section>`;
}

function examBoxesHTML(run, results = false) {
  const { exam } = run;
  const range = results ? { start: 0, end: run.questions.length } : examActiveRange(run);
  const items = [];
  for (let index = range.start; index < range.end; index += 1) {
    const question = run.questions[index];
    if (results) {
      const ev = exam.evals[index];
      if (exam.reviewFilter === 'confident' && !ev.confidentMistake) continue;
      if (exam.reviewFilter === 'wrong' && ev.ok) continue;
      const cls = ev.ok ? 'is-ok' : ev.partial ? 'is-partial' : 'is-bad';
      items.push(
        `<button type="button" class="exam-box ${cls}${index === exam.review ? ' is-current' : ''}${ev.confidentMistake ? ' is-marked' : ''}" data-exam-review="${index}" aria-label="Question ${index + 1}, ${ev.ok ? 'correct' : 'wrong'}">${index + 1}${examIco(ev.ok ? 'check' : 'x')}</button>`
      );
    } else if (exam.cfg.rule !== 'standard' && exam.locked[index]) {
      const ok = choiceOk(question, exam.answers[index]);
      items.push(
        `<button type="button" class="exam-box ${ok ? 'is-ok' : 'is-bad'}${index === run.index ? ' is-current' : ''}" data-exam-go="${index}" aria-label="Question ${index + 1}, ${ok ? 'correct' : 'wrong'}">${index + 1}${examIco(ok ? 'check' : 'x')}</button>`
      );
    } else {
      const look =
        index === run.index && !exam.overview ? ' is-current' : exam.answers[index] !== null ? ' is-done' : '';
      items.push(
        `<button type="button" class="exam-box${look}${exam.marked.has(index) ? ' is-marked' : ''}" data-exam-go="${index}" aria-label="Question ${index + 1}${exam.answers[index] !== null ? ', answered' : ''}${exam.marked.has(index) ? ', bookmarked' : ''}"${index === run.index ? ' aria-current="step"' : ''}>${index + 1}</button>`
      );
    }
  }
  return `<nav class="exam-boxes" aria-label="Questions">${items.join('')}</nav>`;
}

function examOptionsHTML(question, answer, locked = false) {
  if (isText(question))
    return `<div class="typed-answer"><input type="text" id="examTyped" class="typed-input" maxlength="160" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" placeholder="Type your answer" aria-label="Your answer" value="${escapeHTML(typeof answer === 'string' ? answer : '')}"${locked ? ' disabled' : ''}></div>`;
  const picks = choiceList(answer);
  return `<div class="exam-options" role="group" aria-label="Answers">${question.options
    .map((option, index) => {
      const on = picks.includes(index);
      return `<button type="button" class="exam-opt${on ? ' is-picked' : ''}${question.multi ? ' is-multi' : ''}" data-exam-opt="${index}" aria-pressed="${on}"${locked ? ' disabled' : ''}><span class="exam-radio" aria-hidden="true"></span><span class="exam-opt-text">${richText(option)}</span></button>`;
    })
    .join('')}</div>`;
}

function examConfidenceHTML(run, locked = false) {
  if (!run.exam.cfg.confidence) return '';
  const current = run.exam.conf[run.index] || 'unsure';
  const [sOk, sBad, uOk, uBad, gOk, gBad] = run.exam.cfg.confWeights;
  const opts = [
    ['sure', `Sure (${sOk >= 0 ? '+' : ''}${sOk} / ${sBad})`],
    ['unsure', `Unsure (${uOk >= 0 ? '+' : ''}${uOk} / ${uBad})`],
    ['guess', `Guess (${gOk >= 0 ? '+' : ''}${gOk} / ${gBad})`],
  ];
  return `<div class="exam-conf" role="group" aria-label="Confidence">
    <span class="exam-small">Confidence:</span>
    ${opts.map(([key, label]) => `<button type="button" class="exam-conf-btn${current === key ? ' is-on' : ''}" data-exam-conf="${key}" aria-pressed="${current === key}"${locked ? ' disabled' : ''}>${label}</button>`).join('')}
  </div>`;
}

// Every action redraws the exam, so the control that had focus is focused again afterwards (keyboard and screen-reader users).
function renderExam(focusSelector = '') {
  const run = state.localRun;
  if (!run?.exam || run.exam.finished) return;
  const { exam } = run;
  const { cfg } = exam;
  const range = examActiveRange(run);
  const isStepMode = cfg.rule !== 'standard';
  const locked = isStepMode && exam.locked[run.index];
  let body;
  if (exam.overview && !isStepMode) {
    const rows = [];
    for (let index = range.start; index < range.end; index += 1) {
      const question = run.questions[index];
      const done = exam.answers[index] !== null;
      rows.push(
        `<button type="button" class="exam-ov-row" data-exam-go="${index}"><span class="exam-ov-num">№ ${index + 1}</span><span class="exam-ov-text">${richText(question.prompt)}</span>${question.topic ? `<span class="exam-topic" translate="no">${escapeHTML(question.topic)}</span>` : ''}<span class="exam-ov-state${done ? ' is-done' : ''}">${exam.marked.has(index) ? `${examIco('flag')} ` : ''}${done ? 'Answered' : 'Not answered'}</span></button>`
      );
    }
    body = `<div class="exam-overview">${rows.join('')}</div>`;
  } else {
    const question = run.questions[run.index];
    const marked = exam.marked.has(run.index);
    const pickerOpts = [];
    for (let index = range.start; index < range.end; index += 1) {
      pickerOpts.push(
        `<option value="${index}"${index === run.index ? ' selected' : ''}>Question № ${index + 1}</option>`
      );
    }
    body = `<div class="exam-nav">
        <button type="button" class="exam-icon-btn" data-exam="prev" aria-label="Previous question"${run.index <= range.start ? ' disabled' : ''}>${examIco('chev-left')}</button>
        <label class="exam-picker"><span class="sr-only">Go to question</span><select id="examPick">${pickerOpts.join('')}</select></label>
        <button type="button" class="exam-icon-btn" data-exam="next" aria-label="Next question"${run.index >= range.end - 1 ? ' disabled' : ''}>${examIco('chev-right')}</button>
        ${question.topic ? `<span class="exam-topic" translate="no">${escapeHTML(question.topic)}</span>` : ''}
        ${examStarsHTML(question)}
        <button type="button" class="exam-icon-btn exam-star${marked ? ' is-on' : ''}" data-exam="mark" aria-pressed="${marked}" aria-label="Bookmark this question" title="Bookmark this question">${examIco('flag')}</button>
      </div>
      <h2 class="exam-question" tabindex="-1">${richText(question.prompt)}</h2>
      ${mediaHTML(question.image)}
      ${question.multi ? '<div class="exam-hint">Select all that apply</div>' : ''}
      ${examOptionsHTML(question, exam.answers[run.index], locked)}
      ${examConfidenceHTML(run, locked)}
      ${exam.feedback ? `<div class="exam-feedback ${exam.feedbackOk ? 'is-ok' : 'is-bad'}" role="status">${escapeHTML(exam.feedback)}</div>` : ''}`;
  }
  const hasNextStage = !isStepMode && exam.stages.length && exam.stageIndex < exam.stages.length - 1;
  const left = range.end - range.start - examAnsweredInRange(run, range.start, range.end);
  let footBtn;
  let footLine;
  if (isStepMode) {
    if (!locked) {
      footBtn = `<button type="button" class="exam-btn exam-btn-blue exam-finish" data-exam="submit">Submit answer</button>`;
      footLine = 'Pick an answer and press Submit to check immediately.';
    } else {
      const nextOpen = exam.locked.findIndex(isDone => !isDone);
      footBtn =
        nextOpen >= 0
          ? `<button type="button" class="exam-btn exam-btn-blue exam-finish" data-exam="nextopen">Next question</button>`
          : `<button type="button" class="exam-btn exam-btn-blue exam-finish" data-exam="finish">Finish</button>`;
      footLine =
        nextOpen >= 0 ? 'Continue to the next question.' : 'All questions submitted. Press Finish to see your results.';
    }
  } else if (hasNextStage) {
    footBtn = `<button type="button" class="exam-btn exam-btn-blue exam-finish" data-exam="nextstage"${left ? ' aria-describedby="examLeft"' : ''}>Next stage</button>`;
    footLine = left
      ? `Answer every question in this stage to continue (${left} left).`
      : 'Stage complete. Press Next stage to lock it and continue.';
  } else {
    footBtn = `<button type="button" class="exam-btn exam-finish" data-exam="finish"${left ? ' aria-describedby="examLeft"' : ''}>Finish</button>`;
    footLine = left
      ? `Answer every question to finish (${left} left).`
      : 'All questions answered. Press Finish to see your results.';
  }
  $('#playStage').innerHTML = `<div class="exam">
    ${examInfoHTML(run)}
    <section class="exam-panel exam-card">
      ${body}
      ${exam.note ? `<div class="exam-note" role="status" tabindex="-1">${escapeHTML(exam.note)}</div>` : ''}
      <div class="exam-foot">${examBoxesHTML(run)}${footBtn}</div>
      <div class="exam-small" id="examLeft">${footLine}</div>
    </section>
  </div>`;
  bindExam(run);
  hydrateMedia($('#playStage'));
  if (focusSelector) $(focusSelector)?.focus({ preventScroll: true });
}

function examSubmitStep(run) {
  const { exam } = run;
  const { cfg } = exam;
  const index = run.index;
  if (exam.locked[index]) return;
  if (exam.answers[index] === null) {
    exam.note = 'Choose an answer before submitting.';
    renderExam('.exam-note');
    return;
  }
  const question = run.questions[index];
  const ok = choiceOk(question, exam.answers[index]);
  exam.locked[index] = true;
  exam.note = '';
  if (ok) {
    exam.streak += 1;
    exam.bestStreak = Math.max(exam.bestStreak, exam.streak);
    sqSound('correct');
  } else {
    exam.streak = 0;
    sqSound('wrong');
  }
  if (cfg.rule === 'survival') {
    if (!ok) exam.lives = Math.max(0, exam.lives - 1);
    exam.feedbackOk = ok;
    exam.feedback = ok ? `Correct! Streak: ${exam.streak}.` : `Wrong — 1 life lost (${exam.lives} left).`;
    if (exam.lives <= 0) {
      finishExam(false, 'lives');
      return;
    }
  } else if (cfg.rule === 'timebank') {
    const delta = ok ? cfg.bankBonus : -cfg.bankPenalty;
    exam.endAt = Math.max(Date.now(), exam.endAt + delta * 1000);
    exam.lastDelta = delta >= 0 ? `+${delta}s` : `${delta}s`;
    exam.feedbackOk = ok;
    exam.feedback = ok
      ? `Correct! +${cfg.bankBonus}s added to your clock.`
      : `Wrong! -${cfg.bankPenalty}s deducted from your clock.`;
    if (exam.endAt <= Date.now()) {
      finishExam(true);
      return;
    }
    examStartTimer(run);
  }
  const nextOpen = exam.locked.findIndex(done => !done);
  if (nextOpen < 0) {
    finishExam(false);
    return;
  }
  renderExam('[data-exam="nextopen"]');
}

function bindExam(run) {
  const stage = $('#playStage');
  const range = examActiveRange(run);
  const go = (index, focus = '') => {
    run.index = Math.max(range.start, Math.min(range.end - 1, index));
    run.exam.overview = false;
    run.exam.note = '';
    run.exam.feedback = '';
    renderExam(focus);
  };
  stage
    .querySelectorAll('[data-exam-go]')
    .forEach(button =>
      button.addEventListener('click', () =>
        go(
          Number(button.dataset.examGo),
          button.closest('.exam-boxes') ? `[data-exam-go="${button.dataset.examGo}"]` : '.exam-question'
        )
      )
    );
  $('#examPick')?.addEventListener('change', event => go(Number(event.target.value), '#examPick'));
  stage.querySelectorAll('[data-exam]').forEach(button =>
    button.addEventListener('click', () => {
      const action = button.dataset.exam;
      if (action === 'prev')
        go(run.index - 1, run.index - 1 > range.start ? '[data-exam="prev"]' : '[data-exam="next"]');
      else if (action === 'next')
        go(run.index + 1, run.index + 1 < range.end - 1 ? '[data-exam="next"]' : '[data-exam="prev"]');
      else if (action === 'overview') {
        run.exam.overview = !run.exam.overview;
        run.exam.note = '';
        renderExam('[data-exam="overview"]');
      } else if (action === 'mark') {
        if (run.exam.marked.has(run.index)) run.exam.marked.delete(run.index);
        else run.exam.marked.add(run.index);
        renderExam('[data-exam="mark"]');
      } else if (action === 'submit') examSubmitStep(run);
      else if (action === 'nextopen') {
        const idx = run.exam.locked.findIndex(done => !done);
        if (idx >= 0) go(idx, '.exam-question');
        else finishExam(false);
      } else if (action === 'nextstage') examAdvanceStage(run, false);
      else if (action === 'finish') finishExam(false);
    })
  );
  stage
    .querySelectorAll('[data-exam-opt]')
    .forEach(button => button.addEventListener('click', () => examPick(run, Number(button.dataset.examOpt))));
  stage.querySelectorAll('[data-exam-conf]').forEach(button =>
    button.addEventListener('click', () => {
      if (run.exam.cfg.rule !== 'standard' && run.exam.locked[run.index]) return;
      run.exam.conf[run.index] = button.dataset.examConf;
      renderExam(`[data-exam-conf="${button.dataset.examConf}"]`);
    })
  );
  const typed = $('#examTyped');
  if (typed) {
    typed.addEventListener('input', () => {
      const value = typed.value.trim() ? typed.value : null;
      const was = run.exam.answers[run.index] !== null;
      run.exam.answers[run.index] = value;
      if (was !== (value !== null)) examRefreshCounts(run);
    });
    typed.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (run.exam.cfg.rule !== 'standard') examSubmitStep(run);
        else if (run.index < range.end - 1) go(run.index + 1);
      }
    });
  }
}

// Updates the answered count, the boxes and the Finish line without redrawing the question (keeps focus in the text box).
function examRefreshCounts(run) {
  const range = examActiveRange(run);
  const answered = examAnsweredInRange(run, range.start, range.end);
  const left = range.end - range.start - answered;
  const counter = $('#examCount');
  if (counter) counter.textContent = String(answered);
  const box = $(`[data-exam-go="${run.index}"]`);
  if (box)
    box.setAttribute(
      'aria-label',
      `Question ${run.index + 1}${run.exam.answers[run.index] !== null ? ', answered' : ''}`
    );
  const line = $('#examLeft');
  if (line && run.exam.cfg.rule === 'standard')
    line.textContent = left
      ? `Answer every question to finish (${left} left).`
      : 'All questions answered. Press Finish to see your results.';
}

function examPick(run, index) {
  if (run.exam.cfg.rule !== 'standard' && run.exam.locked[run.index]) return;
  const question = run.questions[run.index];
  if (question.multi) {
    const picked = new Set(choiceList(run.exam.answers[run.index]));
    if (picked.has(index)) picked.delete(index);
    else picked.add(index);
    run.exam.answers[run.index] = picked.size ? [...picked].sort((a, b) => a - b) : null;
  } else run.exam.answers[run.index] = index;
  run.exam.note = '';
  sqSound('tick');
  renderExam(`[data-exam-opt="${index}"]`);
}

function finishExam(timedOut, reason = '') {
  const run = state.localRun;
  if (!run?.exam || run.exam.finished) return;
  const { exam } = run;
  const { cfg } = exam;
  if (cfg.rule === 'standard' && !timedOut && !reason) {
    const range = examActiveRange(run);
    const left = [];
    for (let index = range.start; index < range.end; index += 1) if (exam.answers[index] === null) left.push(index);
    if (left.length) {
      // Answers are revealed only once every question has an answer: send the player to the first one still empty.
      run.index = left[0];
      exam.overview = false;
      exam.note = `${left.length} question${left.length === 1 ? ' is' : 's are'} not answered yet. Answer ${left.length === 1 ? 'it' : 'them'} to finish.`;
      renderExam('.exam-note');
      return;
    }
  }
  stopLocalTimer();
  exam.finished = true;
  exam.timedOut = timedOut;
  exam.endReason = reason || (timedOut ? 'timeout' : 'done');
  exam.usedMs = Date.now() - run.startedAt;
  exam.evals = run.questions.map((question, index) =>
    examQuestionEval(question, exam.answers[index], exam.conf[index], cfg)
  );
  run.answered = exam.answers.filter(answer => answer !== null).length;
  run.correct = exam.evals.filter(ev => ev.ok).length;
  const rawScore = exam.evals.reduce((sum, ev) => sum + ev.earned, 0);
  exam.maxScore = exam.evals.reduce((sum, ev) => sum + ev.max, 0);
  run.score = Math.max(0, Math.round(rawScore * 100) / 100);
  exam.pct = exam.maxScore > 0 ? Math.max(0, Math.min(100, Math.round((run.score / exam.maxScore) * 100))) : 0;
  exam.passed = cfg.grading && cfg.pass > 0 ? exam.pct >= cfg.pass : null;
  exam.grade = cfg.grading ? examGradeLabel(exam.pct, cfg.grades) : '';
  exam.confidentMistakes = exam.evals.filter(ev => ev.confidentMistake).length;
  exam.review = Math.max(
    0,
    exam.evals.findIndex(ev => !ev.ok)
  );
  if (typeof recordExamMemory === 'function') {
    recordExamMemory(
      run.quiz,
      run.questions.map((q, idx) => ({ orig: q.orig, ok: exam.evals[idx].ok }))
    );
  }
  sqSound('finish');
  renderExamResults();
  if (run.homework) homeworkFinish(run);
}

function examReviewHTML(run) {
  const index = run.exam.review;
  const question = run.questions[index];
  const answer = run.exam.answers[index];
  const ev = run.exam.evals[index];
  const { cfg } = run.exam;
  let rows;
  if (isText(question)) {
    const ok = ev.ok;
    rows = `<div class="exam-rev ${ok ? 'is-ok' : 'is-bad'}"><span class="exam-rev-text">${answer === null ? 'No answer' : richText(answer)}</span><span class="exam-rev-tag">${examIco(ok ? 'check' : 'x')}Your answer</span></div>
      ${ok ? '' : `<div class="exam-rev is-ok"><span class="exam-rev-text">${richText(answerText(question))}</span><span class="exam-rev-tag">${examIco('check')}Correct answer</span></div>`}`;
  } else {
    const right = correctOf(question);
    const picks = choiceList(answer);
    rows = question.options
      .map((option, optionIndex) => {
        const isRight = right.includes(optionIndex);
        const picked = picks.includes(optionIndex);
        const cls = isRight ? 'is-ok' : picked ? 'is-bad' : '';
        const tag =
          isRight && picked
            ? `${examIco('check')}Your answer, correct`
            : isRight
              ? `${examIco('check')}Correct answer`
              : picked
                ? `${examIco('x')}Your answer`
                : '';
        return `<div class="exam-rev ${cls}${picked ? ' is-picked' : ''}"><span class="exam-radio" aria-hidden="true"></span><span class="exam-rev-text">${richText(option)}</span>${tag ? `<span class="exam-rev-tag">${tag}</span>` : ''}</div>`;
      })
      .join('');
  }
  const metaBits = [`Question № ${index + 1}`];
  if (question.topic) metaBits.push(question.topic);
  if (answer === null) metaBits.push('not answered');
  if (cfg.confidence) metaBits.push(`Confidence: ${run.exam.conf[index] || 'unsure'}`);
  if (cfg.grading || cfg.confidence) metaBits.push(`${examFmtPts(ev.earned)} / ${examFmtPts(ev.max)} pts`);
  if (ev.confidentMistake) metaBits.push('Confident mistake');
  return `<div class="exam-small">${escapeHTML(metaBits.join(' · '))}</div>
    <h2 class="exam-question">${richText(question.prompt)}</h2>
    ${mediaHTML(question.image)}
    <div class="exam-review">${rows}</div>
    ${question.explanation ? `<div class="exam-explain">${richText(question.explanation)}</div>` : ''}`;
}

function examTopicSummaryHTML(run) {
  const byTopic = new Map();
  run.questions.forEach((q, idx) => {
    if (!q.topic) return;
    const key = q.topic;
    const entry = byTopic.get(key) || { ok: 0, total: 0 };
    entry.total += 1;
    if (run.exam.evals[idx].ok) entry.ok += 1;
    byTopic.set(key, entry);
  });
  if (!byTopic.size) return '';
  return `<div class="exam-topic-grid">${[...byTopic.entries()].map(([name, st]) => `<div class="exam-topic-stat"><span translate="no">${escapeHTML(name)}</span><strong>${st.ok} / ${st.total} (${Math.round((st.ok / st.total) * 100)}%)</strong></div>`).join('')}</div>`;
}

function renderExamResults() {
  const run = state.localRun;
  const { exam } = run;
  const { cfg } = exam;
  const total = run.questions.length;
  const minutes = Math.floor(exam.usedMs / 60000);
  const seconds = Math.floor((exam.usedMs % 60000) / 1000);
  const headline = exam.endReason === 'lives' ? 'Out of lives' : exam.timedOut ? 'Time is up' : 'Test finished';
  const subtitle =
    exam.endReason === 'lives'
      ? `You answered ${run.answered} of ${total} questions (best streak: ${exam.bestStreak}).`
      : exam.timedOut
        ? `${run.answered} of ${total} questions answered before the time ran out.`
        : `All ${total} questions answered.`;
  const customScore = Boolean(cfg.grading || cfg.confidence);
  const scoreDisplay = customScore
    ? `${examFmtPts(run.score)} / ${examFmtPts(exam.maxScore)} (${exam.pct}%)`
    : run.score.toLocaleString();
  const gradeBits = [];
  if (exam.passed !== null)
    gradeBits.push(
      `<span class="exam-badge ${exam.passed ? 'is-ok' : 'is-bad'}">${exam.passed ? 'PASS' : 'FAIL'} (${cfg.pass}% needed)</span>`
    );
  if (exam.grade) gradeBits.push(`<span class="exam-badge">${escapeHTML(`Grade: ${exam.grade}`)}</span>`);
  if (cfg.confidence && exam.confidentMistakes > 0)
    gradeBits.push(
      `<span class="exam-badge is-bad">${exam.confidentMistakes} confident mistake${exam.confidentMistakes === 1 ? '' : 's'}</span>`
    );
  const filterButtons =
    cfg.confidence && exam.confidentMistakes > 0
      ? `<div class="exam-filters"><button type="button" class="exam-conf-btn${exam.reviewFilter === 'all' ? ' is-on' : ''}" data-exam-filter="all">All</button><button type="button" class="exam-conf-btn${exam.reviewFilter === 'wrong' ? ' is-on' : ''}" data-exam-filter="wrong">Wrong</button><button type="button" class="exam-conf-btn${exam.reviewFilter === 'confident' ? ' is-on' : ''}" data-exam-filter="confident">Confident mistakes (${exam.confidentMistakes})</button></div>`
      : '';
  $('#playStage').innerHTML = `<div class="exam">
    <section class="exam-panel exam-result-head">
      <div class="exam-result-title">
        <span class="exam-small" translate="no">${escapeHTML(run.quiz.title)}</span>
        <h2>${headline}</h2>
        <span class="exam-small">${subtitle} Answers are shown now.</span>
        ${gradeBits.length ? `<div class="exam-badges">${gradeBits.join('')}</div>` : ''}
      </div>
      <div class="exam-stats">
        <div class="exam-stat"><span class="exam-small">Correct</span><strong class="is-ok">${run.correct} / ${total}</strong></div>
        <div class="exam-stat"><span class="exam-small">${customScore ? 'Score' : 'Points'}</span><strong>${scoreDisplay}</strong></div>
        <div class="exam-stat"><span class="exam-small">Time used</span><strong>${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}</strong></div>
      </div>
    </section>
    <section class="exam-panel exam-card">
      ${examTopicSummaryHTML(run)}
      <div class="exam-review-head"><span class="exam-small">Review</span>${filterButtons}${examBoxesHTML(run, true)}</div>
      <div id="examReview">${examReviewHTML(run)}</div>
      <div class="exam-actions">${run.homework ? '' : `${cfg.smart !== 'off' ? '<button type="button" class="exam-btn" id="examResetMem">Reset memory</button>' : ''}<button type="button" class="exam-btn" id="examAgain">Play again</button><button type="button" class="exam-btn exam-btn-blue" id="examDone">Back to dashboard</button>`}</div>
      <div id="examHomework"></div>
    </section>
  </div>`;
  const showReview = () => {
    $('#examReview').innerHTML = examReviewHTML(run);
    hydrateMedia($('#examReview'));
    $$('[data-exam-review]').forEach(box =>
      box.classList.toggle('is-current', Number(box.dataset.examReview) === exam.review)
    );
  };
  $$('[data-exam-review]').forEach(box =>
    box.addEventListener('click', () => {
      exam.review = Number(box.dataset.examReview);
      showReview();
    })
  );
  $$('[data-exam-filter]').forEach(btn =>
    btn.addEventListener('click', () => {
      exam.reviewFilter = btn.dataset.examFilter;
      const first = exam.evals.findIndex(ev =>
        exam.reviewFilter === 'confident' ? ev.confidentMistake : exam.reviewFilter === 'wrong' ? !ev.ok : true
      );
      if (first >= 0) exam.review = first;
      renderExamResults();
    })
  );
  $('#examResetMem')?.addEventListener('click', () => {
    if (typeof clearExamMemory === 'function') clearExamMemory(run.quiz);
    toast('Exam seen/missed memory cleared.');
  });
  $('#examAgain')?.addEventListener('click', () => startExam(run.quiz, prepareQuizQuestions(run.quiz)));
  $('#examDone')?.addEventListener('click', () => {
    state.localRun = null;
    setView('dashboard');
  });
  hydrateMedia($('#playStage'));
}
