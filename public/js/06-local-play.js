/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

function shuffleArray(items) {
  const output = [...items];
  for (let index = output.length - 1; index > 0; index -= 1) {
    const other = Math.floor(Math.random() * (index + 1));
    [output[index], output[other]] = [output[other], output[index]];
  }
  return output;
}

function examMemoryKey(quiz) {
  const sig = `${quiz.title || ''}|${(quiz.questions || []).length}`;
  let h = 2166136261;
  for (let i = 0; i < sig.length; i += 1) {
    h ^= sig.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `skimquiz-exam-mem-${(h >>> 0).toString(36)}`;
}
function loadExamMemory(quiz) {
  try {
    const raw = typeof localStorage !== 'undefined' && localStorage.getItem(examMemoryKey(quiz));
    if (!raw) return { seen: [], missed: [] };
    const parsed = JSON.parse(raw);
    return {
      seen: Array.isArray(parsed.seen) ? parsed.seen.filter(n => Number.isInteger(n) && n >= 0) : [],
      missed: Array.isArray(parsed.missed) ? parsed.missed.filter(n => Number.isInteger(n) && n >= 0) : [],
    };
  } catch {
    return { seen: [], missed: [] };
  }
}
function saveExamMemory(quiz, mem) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(examMemoryKey(quiz), JSON.stringify(mem));
  } catch {}
}
function clearExamMemory(quiz) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(examMemoryKey(quiz));
  } catch {}
}
function recordExamMemory(quiz, results) {
  const mem = loadExamMemory(quiz);
  const seen = new Set(mem.seen);
  const missed = new Set(mem.missed);
  for (const { orig, ok } of results) {
    if (!Number.isInteger(orig) || orig < 0) continue;
    seen.add(orig);
    if (ok) missed.delete(orig);
    else missed.add(orig);
  }
  if (seen.size >= (quiz.questions || []).length) seen.clear();
  saveExamMemory(quiz, { seen: [...seen], missed: [...missed] });
}

function pickFromPool(items, want, smart, ratio, mem) {
  if (!want || !items.length) return [];
  if (items.length <= want) return shuffleArray(items);
  if (smart === 'norepeat') {
    const seen = new Set(mem.seen);
    const unseen = shuffleArray(items.filter(q => !seen.has(q.orig)));
    if (unseen.length >= want) return unseen.slice(0, want);
    const rest = shuffleArray(items.filter(q => seen.has(q.orig)));
    return [...unseen, ...rest.slice(0, want - unseen.length)];
  }
  if (smart === 'ratio') {
    const seen = new Set(mem.seen);
    const missed = new Set(mem.missed);
    const unseenList = shuffleArray(items.filter(q => !seen.has(q.orig)));
    const missedList = shuffleArray(items.filter(q => seen.has(q.orig) && missed.has(q.orig)));
    const reviewList = shuffleArray(items.filter(q => seen.has(q.orig) && !missed.has(q.orig)));
    const sum = (ratio[0] || 0) + (ratio[1] || 0) + (ratio[2] || 0);
    if (sum > 0) {
      const wUnseen = Math.round((want * (ratio[0] || 0)) / sum);
      const wMissed = Math.round((want * (ratio[1] || 0)) / sum);
      const wReview = Math.max(0, want - wUnseen - wMissed);
      const chosen = [
        ...unseenList.slice(0, wUnseen),
        ...missedList.slice(0, wMissed),
        ...reviewList.slice(0, wReview),
      ];
      const used = new Set(chosen.map(q => q.orig));
      if (chosen.length < want) {
        const overflow = [...unseenList, ...missedList, ...reviewList].filter(q => !used.has(q.orig));
        chosen.push(...overflow.slice(0, want - chosen.length));
      }
      return chosen.slice(0, want);
    }
  }
  return shuffleArray(items).slice(0, want);
}

function prepareQuizQuestions(quiz, { all = false } = {}) {
  const mappedAll = quiz.questions.map((question, orig) => {
    const topic = question.topic || '';
    if (isSpecial(question)) return { ...qkPrepare(question, quiz.shuffleOptions), topic, orig }; // js/02d-kinds.js
    if (isText(question))
      return {
        kind: 'text',
        prompt: question.prompt,
        options: [],
        accepted: [...question.accepted],
        correctIndex: -1,
        correctIndexes: [],
        multi: false,
        explanation: question.explanation,
        topic,
        image: question.image,
        orig,
      };
    const right = correctOf(question);
    const paired = question.options.map((option, index) => ({ option, correct: right.includes(index) }));
    const randomized = quiz.shuffleOptions ? shuffleArray(paired) : paired;
    const keys = randomized.map((item, index) => (item.correct ? index : -1)).filter(index => index >= 0);
    return {
      prompt: question.prompt,
      options: randomized.map(item => item.option),
      correctIndex: keys[0],
      correctIndexes: keys,
      multi: keys.length > 1,
      explanation: question.explanation,
      topic,
      image: question.image,
      orig,
    };
  });
  // Exam mode (js/06d-exam.js) shows multiple-choice and typed questions only; other types play in the normal game screen.
  const mapped = quiz.design && !all ? mappedAll.filter(q => !isSpecial(q)) : mappedAll;
  const cfg = parseExamConfig(quiz.exam || {});
  const mem = !all && quiz.design && cfg.smart !== 'off' ? loadExamMemory(quiz) : { seen: [], missed: [] };
  const smart = !all && quiz.design ? cfg.smart : 'off';

  // Topic-quota blueprint (works with both Precise 1/2/3-answer mix and Random pool, plus Smart coverage).
  if (!all && quiz.design && cfg.topics.length) {
    const precise = quiz.examPool !== 'random';
    const remMix = precise ? parseExamMix(quiz.examMix) : null;
    const chosen = [];
    const used = new Set();
    for (const { topic, count } of cfg.topics) {
      const key = normTopic(topic);
      const pool = mapped.filter(q => !used.has(q.orig) && normTopic(q.topic) === key);
      if (!pool.length) continue;
      if (precise && remMix && remMix[0] + remMix[1] + remMix[2] > 0) {
        const remSum = remMix[0] + remMix[1] + remMix[2];
        const topicPicked = [];
        for (let b = 0; b < 3; b += 1) {
          const bPool = pool.filter(q => examAnswerBucket(q) === b + 1);
          const share = Math.min(remMix[b], Math.round((count * remMix[b]) / remSum));
          const take = pickFromPool(bPool, Math.min(share, count - topicPicked.length), smart, cfg.ratio, mem);
          take.forEach(q => {
            topicPicked.push(q);
            used.add(q.orig);
            remMix[b] = Math.max(0, remMix[b] - 1);
          });
        }
        if (topicPicked.length < count) {
          const leftPool = pool.filter(q => !used.has(q.orig));
          const extra = pickFromPool(leftPool, count - topicPicked.length, smart, cfg.ratio, mem);
          extra.forEach(q => {
            topicPicked.push(q);
            used.add(q.orig);
            const b = examAnswerBucket(q) - 1;
            remMix[b] = Math.max(0, remMix[b] - 1);
          });
        }
        chosen.push(...topicPicked);
      } else {
        const take = pickFromPool(pool, count, smart, cfg.ratio, mem);
        take.forEach(q => {
          chosen.push(q);
          used.add(q.orig);
        });
      }
    }
    if (chosen.length) {
      if (quiz.shuffleQuestions) return shuffleArray(chosen);
      return precise
        ? chosen.sort((a, b) => examAnswerBucket(a) - examAnswerBucket(b) || a.orig - b.orig)
        : chosen.sort((a, b) => a.orig - b.orig);
    }
  }

  // Exam precise mode: pick exact counts of 1-answer, 2-answer, and 3-answer questions (default 10 / 5 / 5 = 20).
  if (!all && quiz.design && quiz.examPool !== 'random') {
    const mix = parseExamMix(quiz.examMix);
    const wanted = mix[0] + mix[1] + mix[2];
    if (wanted > 0) {
      const buckets = [[], [], []];
      for (const question of mapped) buckets[examAnswerBucket(question) - 1].push(question);
      const picked = buckets.flatMap((bucket, index) => {
        const want = mix[index];
        if (!want || !bucket.length) return [];
        const slice = pickFromPool(bucket, want, smart, cfg.ratio, mem);
        return quiz.shuffleQuestions ? slice : slice.sort((a, b) => a.orig - b.orig);
      });
      if (picked.length) return quiz.shuffleQuestions ? shuffleArray(picked) : picked;
    }
  }
  // Question pool: take `pick_questions` at random (or via smart coverage), kept in the quiz's own order unless questions are shuffled too.
  const pick = Number(quiz.pickQuestions) || 0;
  if (!all && pick > 0 && pick < mapped.length) {
    const chosen = pickFromPool(mapped, pick, smart, cfg.ratio, mem);
    return quiz.shuffleQuestions ? chosen : chosen.sort((a, b) => a.orig - b.orig);
  }
  return quiz.shuffleQuestions ? shuffleArray(mapped) : mapped;
}

// opts.extra: extra time in percent (50 = 1.5 times as long). Homework passes the teacher's value for this student; otherwise the
// player's own "Extra time" setting (Settings > Reading & focus comfort) applies. Live games never come through here.
function startLocalQuiz(quizOrRecord, opts = {}) {
  let quiz;
  try {
    quiz = typeof quizOrRecord.raw === 'string' ? parseMarkdownQuiz(quizOrRecord.raw) : { ...quizOrRecord };
  } catch (error) {
    toast(error.message, 'error');
    return;
  }
  const extra =
    opts.extra != null ? Number(opts.extra) || 0 : typeof getComfort === 'function' ? getComfort().extraTime : 0;
  if (extra > 0) {
    const factor = 1 + extra / 100;
    if (quiz.secondsPerQuestion > 0) quiz.secondsPerQuestion = Math.round(quiz.secondsPerQuestion * factor);
    if (quiz.examMinutes > 0) quiz.examMinutes = Math.round(quiz.examMinutes * factor);
    if (quiz.exam && typeof quiz.exam === 'object') {
      quiz.exam = { ...quiz.exam, bankStart: Math.round((quiz.exam.bankStart || 0) * factor) };
      if (Array.isArray(quiz.exam.stages))
        quiz.exam.stages = quiz.exam.stages.map(stage => ({
          ...stage,
          minutes: stage.minutes ? Math.round(stage.minutes * factor) : stage.minutes,
        }));
    }
    quiz.extraTime = extra;
  }
  if (quiz.type === 'lesson') return startLocalLesson(quiz);
  if (quiz.type === 'flashcards') return startLocalCards(quiz);
  if (quiz.type === 'tickets') return startLocalTickets(quiz);
  if ((quiz.type === 'quiz' || quiz.type === 'passage') && quiz.masteryMode && typeof startMasteryDrill === 'function')
    return startMasteryDrill(quiz);
  const resume = opts.resume && localResumable(quiz) ? opts.resume : null;
  const questions = (resume && resumeQuestions(quiz, resume)) || prepareQuizQuestions(quiz);
  // A quiz with an exam design plays in exam mode (06d-exam.js); every other quiz uses the normal game screen.
  if (quiz.type === 'quiz' && quiz.design && typeof startExam === 'function') return startExam(quiz, questions);
  delete document.documentElement.dataset.quizDesign;
  const run = {
    quiz,
    questions,
    index: 0,
    score: 0,
    correct: 0,
    answered: 0,
    selected: null,
    locked: false,
    remaining: quiz.secondsPerQuestion,
    startedAt: Date.now(),
    game: quiz.revealEnd ? parseGame({}) : quiz.game || parseGame({}),
    armed: {},
    log: [],
  };
  run.ps = newPlayState(run.game);
  if (resume && questions.resumed) {
    const at = Math.max(0, Math.min(questions.length, Number(resume.i) || 0));
    Object.assign(run, {
      index: at,
      score: Math.max(0, Number(resume.s) || 0),
      correct: Math.max(0, Number(resume.c) || 0),
      log: Array.isArray(resume.l) ? resume.l.slice(0, at) : [],
      resumed: true,
    });
    if (resume.ps && typeof resume.ps === 'object') run.ps = { ...run.ps, ...resume.ps };
    if (Number.isFinite(resume.rem) && resume.rem > 0 && quiz.secondsPerQuestion > 0)
      run.resumeRemaining = Math.max(5, Math.min(quiz.secondsPerQuestion, Math.round(resume.rem)));
  }
  state.localRun = run;
  setView('play');
  useQuizAnimation(quiz.animation);
  $('#playModeLabel').textContent = quiz.type === 'passage' ? 'READING PASSAGE' : 'LOCAL PRACTICE';
  if (quiz.type === 'passage') renderLocalPassage();
  else renderLocalQuestion();
}

/* ---------- Saved progress (homework): a run that survives a closed tab, a dead battery or a lost connection ----------
   localProgress() describes a run in a few numbers: question order (original indexes), the order of each question's options when
   they were shuffled, the answers so far, points and the time left. js/08b-homework.js keeps it on the device and, for class-list
   homework, sealed on the server; startLocalQuiz(..., { resume }) rebuilds the same run from it. Plain quizzes only: exam designs
   and Mastery Drill have their own flow. Redemption questions at the end are not saved (they are a bonus round). */
const localResumable = quiz => quiz.type === 'quiz' && !quiz.design && !quiz.masteryMode;
function localProgress(run) {
  const count = run.redeem ? run.redeem.from : run.questions.length;
  const list = run.questions.slice(0, count);
  const next = Math.min(count, run.locked ? run.index + 1 : run.index);
  const base = run.quiz.questions;
  return {
    v: 1,
    o: list.map(q => q.orig),
    x: list.map(q =>
      isSpecial(q)
        ? q.perm || 0
        : !run.quiz.shuffleOptions || isText(q)
          ? 0
          : q.options.map(option => base[q.orig].options.indexOf(option))
    ),
    i: next,
    l: run.log.slice(0, next).map(v => (v === undefined ? null : v)),
    s: run.score,
    c: run.correct,
    ps: run.ps,
    rem: !run.locked && run.index < count && run.quiz.secondsPerQuestion > 0 ? run.remaining : 0,
    t: Date.now(),
  };
}
function resumeQuestions(quiz, p) {
  const base = quiz.questions;
  if (
    !Array.isArray(p?.o) ||
    !p.o.length ||
    p.o.some(n => !Number.isInteger(n) || n < 0 || n >= base.length) ||
    new Set(p.o).size !== p.o.length
  )
    return null;
  const list = p.o.map((orig, at) => {
    const q = base[orig];
    if (isSpecial(q))
      return { ...qkPrepare(q, quiz.shuffleOptions, Array.isArray(p.x) ? p.x[at] : null), topic: q.topic || '', orig };
    if (isText(q))
      return {
        kind: 'text',
        prompt: q.prompt,
        options: [],
        accepted: [...q.accepted],
        correctIndex: -1,
        correctIndexes: [],
        multi: false,
        explanation: q.explanation,
        topic: q.topic || '',
        image: q.image,
        orig,
      };
    const perm =
      Array.isArray(p.x) &&
      Array.isArray(p.x[at]) &&
      p.x[at].length === q.options.length &&
      new Set(p.x[at]).size === q.options.length &&
      p.x[at].every(n => Number.isInteger(n) && n >= 0 && n < q.options.length)
        ? p.x[at]
        : q.options.map((_, i) => i);
    const right = correctOf(q);
    const keys = perm.map((from, index) => (right.includes(from) ? index : -1)).filter(index => index >= 0);
    return {
      prompt: q.prompt,
      options: perm.map(from => q.options[from]),
      correctIndex: keys[0],
      correctIndexes: keys,
      multi: keys.length > 1,
      explanation: q.explanation,
      topic: q.topic || '',
      image: q.image,
      orig,
    };
  });
  list.resumed = true;
  return list;
}
function localCheckpoint(run) {
  if (
    run.homework &&
    typeof hwProgressSave === 'function' &&
    localResumable(run.quiz) &&
    !(run.redeem && run.index >= run.redeem.from)
  )
    hwProgressSave(run);
}
// "My mistakes" (js/06e-mistakes.js): a wrong answer is kept on this device, only when the right answer is already on screen.
function localRememberMistake(run, question, ok) {
  if (typeof mistakesRecord !== 'function' || run.quiz.revealEnd || run.homework?.graded) return;
  mistakesRecord(run.quiz, question, ok);
}

function stopLocalTimer() {
  if (state.localTimer) window.clearTimeout(state.localTimer);
  state.localTimer = null;
}

function renderLocalQuestion() {
  stopLocalTimer();
  const run = state.localRun;
  if (!run) return;
  if (run.index >= run.questions.length) {
    if (startLocalRedemption(run)) return;
    endLocalRedemption(run);
    return renderLocalResults();
  }
  if (run.quiz.countdownSeconds > 0 && run.countdownFor !== run.index) {
    run.countdownFor = run.index;
    runCountdown(
      '#playStage',
      run.quiz.countdownSeconds * 1000,
      `QUESTION ${run.index + 1} / ${run.questions.length}`,
      () => {
        if (state.localRun === run) renderLocalQuestion();
      }
    );
    return;
  }
  run.selected = null;
  run.locked = false;
  run.answered = 0;
  run.remaining = run.resumeRemaining || run.quiz.secondsPerQuestion; // after a resume, the time that was left on this question
  run.resumeRemaining = 0;
  run.armed = {};
  run.qStart = Date.now();
  const question = run.questions[run.index];
  const progress = (run.index / run.questions.length) * 100;
  $('#playStage').innerHTML = `<div class="play-card">
    <div class="play-progress-row"><span>${run.redeem && run.index >= run.redeem.from ? `REDEMPTION ${run.index - run.redeem.from + 1} / ${run.questions.length - run.redeem.from}` : `QUESTION ${run.index + 1} / ${run.questions.length}`}</span><span>${run.quiz.revealEnd ? 'ANSWERS AT THE END' : `${run.score.toLocaleString()} PTS`}</span></div>
    <div class="progress-track"><div class="progress-fill" style="width:${progress}%"></div></div>
    ${gameUsed(run.game) ? gameHeadHTML(run.game, run.ps, null) : ''}
    ${passageFoldHTML(run.quiz)}
    <h2 class="play-question">${richText(question.prompt)}</h2>
    ${mediaHTML(question.image)}
    ${question.multi ? '<div class="multi-hint" id="multiHint">Select all that apply</div>' : ''}
    ${isSpecial(question) ? qkInputHTML(question, 'local') : isText(question) ? typedInputHTML('localTyped') : `<div class="play-options${question.options.length > 6 ? ' dense' : ''}">${question.options.map((option, index) => `<button class="play-option" data-local-option="${index}"${question.multi ? ' aria-pressed="false"' : ''}><span class="option-letter">${String.fromCharCode(65 + index)}</span><span class="play-option-copy">${richText(option)}</span></button>`).join('')}</div>`}
    ${gameSlotsHTML(run.game)}<div id="localFeedback"></div>
    <div class="play-bottom"><span class="timer-chip" id="localTimer">${run.quiz.secondsPerQuestion ? `◷ ${run.remaining}s remaining` : '∞ No time limit'}</span><button class="button button-primary" id="localContinue" disabled>Submit answer</button></div>
  </div>`;
  $$('[data-local-option]').forEach(button =>
    button.addEventListener('click', () => selectLocalAnswer(Number(button.dataset.localOption)))
  );
  $('#localContinue').addEventListener('click', () => submitLocalAnswer());
  if (isSpecial(question)) {
    qkMount(
      $('#playStage'),
      question,
      choice => {
        run.selected = choice;
        $('#localContinue').disabled = choice === null;
      },
      () => run.locked
    );
  }
  const typedBox = $('#localTyped');
  if (typedBox) {
    typedBox.addEventListener('input', () => {
      if (run.locked) return;
      run.selected = typedBox.value.trim() ? typedBox.value : null;
      $('#localContinue').disabled = run.selected === null;
      $('#localContinue').textContent = run.quiz.revealEnd
        ? run.index === run.questions.length - 1
          ? 'Finish'
          : 'Save and next →'
        : 'Check answer';
    });
    typedBox.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submitLocalAnswer();
      }
    });
    typedBox.focus({ preventScroll: true });
  }
  if (gameUsed(run.game))
    mountGameControls(run.game, run.ps, run.armed, run.quiz.secondsPerQuestion > 0, () => run.locked);
  hydrateMedia($('#playStage'));
  if (run.quiz.secondsPerQuestion > 0) {
    const endAt = Date.now() + run.remaining * 1000;
    const timer = $('#localTimer');
    tickSeconds(state, 'localTimer', endAt, seconds => {
      if (state.localRun !== run) return false;
      run.remaining = seconds;
      if (timer?.isConnected) {
        timer.textContent = `◷ ${seconds}s remaining`;
        timer.classList.toggle('warning', seconds <= 5);
      }
      if (seconds <= 0) {
        submitLocalAnswer(true);
        return false;
      }
    });
  }
}

function selectLocalAnswer(index) {
  const run = state.localRun;
  if (!run || run.locked) return;
  const question = run.questions[run.index];
  if (question.multi) {
    // Several correct answers: each tap toggles one option; run.selected is a sorted list, or null when nothing is picked.
    const picked = new Set(choiceList(run.selected));
    if (picked.has(index)) picked.delete(index);
    else picked.add(index);
    run.selected = picked.size ? [...picked].sort((a, b) => a - b) : null;
    const hint = $('#multiHint');
    if (hint)
      hint.textContent = run.selected
        ? `${run.selected.length} selected · select all that apply`
        : 'Select all that apply';
  } else run.selected = index;
  const picks = choiceList(run.selected);
  $$('[data-local-option]').forEach(button => {
    const on = picks.includes(Number(button.dataset.localOption));
    button.classList.toggle('selected', on);
    if (question.multi) button.setAttribute('aria-pressed', String(on));
  });
  $('#localContinue').disabled = run.selected === null;
  $('#localContinue').textContent = run.quiz.revealEnd
    ? run.index === run.questions.length - 1
      ? 'Finish'
      : 'Save and next →'
    : 'Check answer';
}

function submitLocalAnswer(timedOut = false) {
  const run = state.localRun;
  if (!run || run.locked) return;
  if (!timedOut && run.selected === null) return;
  run.locked = true;
  stopLocalTimer();
  const question = run.questions[run.index];
  const isCorrect = choiceOk(question, run.selected);
  run.log[run.index] = run.selected;
  const redeem = question.redeemOf != null;
  if (isSpecial(question)) qkLock($('#playStage'), question, run.selected);
  if (!isScored(question)) {
    // Poll, open answer and word cloud: kept, no points, not counted as right or wrong.
    run.answered += 1;
    localCheckpoint(run);
    if (run.quiz.revealEnd && !redeem) {
      run.index += 1;
      renderLocalQuestion();
      return;
    }
    const feedback = $('#localFeedback');
    feedback.className = 'answer-feedback good';
    feedback.innerHTML = `${run.selected === null ? 'Time is up.' : question.kind === 'poll' ? 'Thanks for voting.' : 'Your answer is saved.'} ${answerLineHTML(question)}${question.explanation ? ` ${richText(question.explanation)}` : ''}`;
    localAfterAnswer(run);
    return;
  }
  // The quiz's points rule (02c-game.js scoreAnswer) for every path below.
  const seconds = run.quiz.secondsPerQuestion;
  const scoreThis = game =>
    scoreAnswer(game, run.ps, {
      answered: run.selected !== null,
      ok: isCorrect,
      elapsed: seconds > 0 ? (seconds - run.remaining) * 1000 : 0,
      duration: seconds * 1000,
      armed: [],
      part: game.pts?.partial ? partialCredit(question, run.selected) : 0,
    });
  if (run.quiz.revealEnd && !redeem) {
    // Answers stay hidden until the last question: score quietly, no sound, no marking, straight on to the next question.
    run.score = addPoints(run.score, scoreThis(plainGame(run.quiz.game)).gained);
    if (isCorrect) run.correct += 1;
    run.answered += 1;
    localCheckpoint(run);
    run.index += 1;
    renderLocalQuestion();
    return;
  }
  if ($('#localTyped')) {
    $('#localTyped').disabled = true;
    $('#localTyped').classList.add(isCorrect ? 'ok' : 'bad');
  }
  if (gameUsed(run.game) && !redeem) return finishLocalGameAnswer(run, question, isCorrect);
  // A redemption question wins back the question's points when it is right (no speed bonus, no penalty, streaks untouched).
  const plain = redeem
    ? { gained: isCorrect ? Math.max(0, (run.game.pts || POINTS_DEFAULT).correct) : 0, partial: false }
    : scoreThis(run.game);
  run.score = addPoints(run.score, plain.gained);
  if (redeem) {
    if (isCorrect) {
      run.redeem.won += 1;
      run.redeem.points += plain.gained;
    }
  } else {
    if (isCorrect) run.correct += 1;
    run.answered += 1;
  }
  localCheckpoint(run);
  if (!redeem) localRememberMistake(run, question, isCorrect);
  sqResultSound(isCorrect);
  $$('[data-local-option]').forEach(button => {
    const optionIndex = Number(button.dataset.localOption);
    button.disabled = true;
    button.classList.toggle('correct', correctOf(question).includes(optionIndex));
    button.classList.toggle(
      'incorrect',
      choiceList(run.selected).includes(optionIndex) && !correctOf(question).includes(optionIndex)
    );
  });
  const feedback = $('#localFeedback');
  const explanation = question.explanation ? ` ${richText(question.explanation)}` : '';
  feedback.className = `answer-feedback ${isCorrect ? 'good' : 'bad'}`;
  const pointsNote = plain.gained ? ` ${fmtPts(plain.gained)} points.` : '';
  feedback.innerHTML = timedOut
    ? `Time is up.${pointsNote} ${answerLineHTML(question)}${explanation}`
    : isCorrect
      ? `Correct!${pointsNote}${explanation}`
      : `${plain.partial ? 'Partly right.' : 'Not quite.'}${pointsNote} ${answerLineHTML(question)}${explanation}`;
  localAfterAnswer(run);
}

// The Next button (and the automatic pause, if the quiz has one) after an answer.
function localAfterAnswer(run) {
  $('#localContinue').disabled = false;
  $('#localContinue').textContent = run.index === run.questions.length - 1 ? 'See results' : 'Next question →';
  $('#localContinue').onclick = () => {
    run.index += 1;
    renderLocalQuestion();
  };
  if (run.quiz.breakSeconds > 0) {
    // Automatic pause before the next question; clicking the button still skips it (renderLocalQuestion stops this timer).
    const goAt = Date.now() + run.quiz.breakSeconds * 1000;
    const label = run.index === run.questions.length - 1 ? 'See results' : 'Next question';
    const button = $('#localContinue');
    tickSeconds(state, 'localTimer', goAt, seconds => {
      if (state.localRun !== run) return false;
      if (button?.isConnected) button.textContent = `${label} in ${seconds}s`;
      if (seconds <= 0) {
        run.index += 1;
        renderLocalQuestion();
        return false;
      }
    });
  }
}

// Streaks, power-ups and Review/Quick feedback (02c-game.js). Same scoring as a live room; the break_seconds pause is not used here.
function finishLocalGameAnswer(run, question, ok) {
  const answered = run.selected !== null;
  const r = scoreAnswer(run.game, run.ps, {
    answered,
    ok,
    elapsed: Math.max(0, Date.now() - run.qStart),
    duration: run.quiz.secondsPerQuestion * 1000,
    armed: armedList(run.armed),
    part: run.game.pts?.partial ? partialCredit(question, run.selected) : 0,
  });
  run.score = addPoints(run.score, r.gained);
  sqResultSound(ok, r.streak);
  if (ok) run.correct += 1;
  run.answered += 1;
  localCheckpoint(run);
  localRememberMistake(run, question, ok);
  const advance = () => {
    if (state.localRun !== run) return;
    run.index += 1;
    renderLocalQuestion();
  };
  const last = run.index === run.questions.length - 1;
  const view = {
    who: 'LOCAL PRACTICE',
    qn: run.index + 1,
    total: run.questions.length,
    prompt: question.prompt,
    options: question.options,
    accepted: isText(question) ? question.accepted : undefined,
    correctIndex: question.correctIndex,
    correct: correctOf(question),
    picked: run.selected,
    answered,
    explanation: question.explanation,
    r,
    game: run.game,
    score: run.score,
    next: { id: 'localNextButton', label: last ? 'See results' : 'Next question →' },
  };
  if (afterMode(run.game) === 'quick') {
    $('#playStage').innerHTML = answerQuickHTML(view);
    state.localTimer = runQuickBar(advance);
  } else {
    $('#playStage').innerHTML = answerReviewHTML(view);
    $('#localNextButton').addEventListener('click', advance);
  }
}

/* ---------- Redemption questions (quiz option `redemption: on`) ----------
   After the last question, the player gets another try at some questions they got wrong: 1, plus 1 for every 15 questions, 3 at
   most, picked at random. They are added after the quiz for this run only; endLocalRedemption takes them off again before the
   results, so accuracy, reviews and homework marks still describe the first try. Not for graded homework: there the server marks. */
const redemptionCount = total => Math.min(3, 1 + Math.floor(total / 15));
function startLocalRedemption(run) {
  if (!run.quiz.redemption || run.redeem || run.homework?.graded) return false;
  const missed = run.questions
    .map((question, index) => (choiceOk(question, run.log[index] ?? null) ? -1 : index))
    .filter(index => index >= 0);
  if (!missed.length) return false;
  const picks = shuffleArray(missed)
    .slice(0, redemptionCount(run.questions.length))
    .sort((a, b) => a - b);
  run.redeem = { from: run.questions.length, won: 0, points: 0, count: picks.length };
  picks.forEach(index => run.questions.push({ ...run.questions[index], redeemOf: index }));
  const points = Math.max(0, (run.game.pts || POINTS_DEFAULT).correct);
  $('#playStage').innerHTML =
    `<div class="play-card result-hero redeem-intro"><div class="result-score">↺</div><h2>Redemption round</h2>
    <p>Another try at ${picks.length === 1 ? 'one question' : `${picks.length} questions`} you missed. Each right answer wins back ${points.toLocaleString()} points.</p>
    <div class="actions" style="justify-content:center"><button class="button button-primary" id="redeemStart" type="button">Start</button><button class="button" id="redeemSkip" type="button">Skip to results</button></div></div>`;
  $('#redeemStart').addEventListener('click', () => renderLocalQuestion());
  $('#redeemSkip').addEventListener('click', () => {
    run.index = run.questions.length;
    renderLocalQuestion();
  });
  sqSound('finish');
  return true;
}
function endLocalRedemption(run) {
  if (!run.redeem || run.redeem.done) return;
  run.redeem.done = true;
  run.questions.length = run.redeem.from;
  run.log.length = Math.min(run.log.length, run.redeem.from);
}

function renderLocalResults() {
  stopLocalTimer();
  const run = state.localRun;
  if (run.homework?.graded) {
    homeworkFinishGraded(run);
    return;
  } // the server marks it (08b-homework.js)
  const percent = Math.round((run.correct / Math.max(1, run.questions.filter(isScored).length)) * 100); // polls, open answers and word clouds do not count
  sqSound('finish');
  // "Answers at the end": the right answers appear only now, so this is when the wrong ones are kept for "My mistakes".
  if (run.quiz.revealEnd && typeof mistakesRecord === 'function')
    run.questions.forEach((question, index) =>
      mistakesRecord(run.quiz, question, choiceOk(question, run.log[index] ?? null))
    );
  const mistakesLeft = typeof mistakesAll === 'function' ? mistakesAll().length : 0;
  $('#playStage').innerHTML = `<div class="play-card result-hero">
    <div class="result-score">${percent}%</div>
    <h2>${percent >= 80 ? 'Great sprint!' : percent >= 50 ? 'Nice run!' : 'Good practice.'}</h2>
    <p>You finished <strong>${escapeHTML(run.quiz.title)}</strong>.</p>
    <div class="result-stats"><div class="result-stat"><strong>${run.correct}/${run.questions.filter(isScored).length}</strong><span>Correct answers</span></div><div class="result-stat"><strong>${run.score.toLocaleString()}</strong><span>Points earned</span></div>${run.redeem ? `<div class="result-stat"><strong>${run.redeem.won}/${run.redeem.count}</strong><span>Redeemed (+${run.redeem.points.toLocaleString()})</span></div>` : ''}</div>
    ${run.quiz.revealEnd ? localReviewHTML(run) : ''}
    <div class="actions" style="justify-content:center">${run.homework || run.quiz.mistakes ? '' : '<button class="button" id="localDrillBtn">Mastery Drill (5 at a time)</button>'}${mistakesLeft && !run.homework ? `<button class="button" id="localMistakesBtn">${run.quiz.mistakes ? `${mistakesLeft} still to learn` : `My mistakes (${mistakesLeft})`}</button>` : ''}<button class="button button-primary" id="finishLocalButton">Back to dashboard</button></div>
  </div>`;
  $('#localDrillBtn')?.addEventListener('click', () => startMasteryDrill(run.quiz));
  $('#localMistakesBtn')?.addEventListener('click', () => {
    state.localRun = null;
    setView('mistakes');
  });
  $('#finishLocalButton').addEventListener('click', () => {
    state.localRun = null;
    setView('dashboard');
  });
  if (run.homework) homeworkFinish(run);
}

function localReviewHTML(run) {
  return answerReviewListHTML(
    run.questions.map((question, index) => ({
      prompt: question.prompt,
      options: question.options,
      accepted: isText(question) ? question.accepted : undefined,
      correct: correctOf(question),
      picked: run.log[index] ?? null,
      explanation: question.explanation,
      ok: choiceOk(question, run.log[index]),
    }))
  );
}
