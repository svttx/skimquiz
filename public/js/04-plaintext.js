/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* ---------- Plain-text quiz format ---------- */
const LETTERS = 'ABCDEFGHIJKL'; // one letter per possible option (MAX_OPTIONS = 12)
const oneLine = value =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const looksMarkdown = source => /^\uFEFF?\s*---\s*\r?\n/.test(source) || /^##\s+\S/m.test(source);

function examConfigLines(rawCfg) {
  const cfg = parseExamConfig(rawCfg || {});
  let out = '';
  if (cfg.rule !== 'standard') out += `exam_rule: ${cfg.rule}\n`;
  if (cfg.rule === 'survival') out += `exam_lives: ${cfg.lives}\n`;
  if (cfg.rule === 'timebank')
    out += `exam_bank_start: ${cfg.bankStart}\nexam_bank_bonus: ${cfg.bankBonus}\nexam_bank_penalty: ${cfg.bankPenalty}\n`;
  if (cfg.smart !== 'off') out += `exam_smart: ${cfg.smart}\n`;
  if (cfg.smart === 'ratio') out += `exam_ratio: ${cfg.ratio.join(', ')}\n`;
  if (cfg.grading) {
    out += 'exam_grading: true\n';
    out += `exam_points: ${cfg.points.join(', ')}\n`;
    if (cfg.partial) out += 'exam_partial: true\n';
    if (cfg.penalty) out += `exam_penalty: ${cfg.penalty}\n`;
    if (cfg.pass) out += `exam_pass: ${cfg.pass}\n`;
    if (cfg.grades.length) out += `exam_grades: ${formatExamGrades(cfg.grades)}\n`;
  }
  if (cfg.topics.length) out += `exam_topics: ${formatExamTopics(cfg.topics)}\n`;
  if (cfg.confidence) {
    out += 'exam_confidence: true\n';
    out += `exam_conf_weights: ${cfg.confWeights.join(', ')}\n`;
  }
  if (cfg.stages.length) {
    out += `exam_stages: ${formatExamStages(cfg.stages)}\n`;
    if (!cfg.stageLock) out += 'exam_stage_lock: false\n';
  }
  return out;
}

function examConfigPlainLines(rawCfg) {
  const cfg = parseExamConfig(rawCfg || {});
  let out = '';
  if (cfg.rule !== 'standard') out += `Exam rule: ${cfg.rule}\n`;
  if (cfg.rule === 'survival') out += `Exam lives: ${cfg.lives}\n`;
  if (cfg.rule === 'timebank')
    out += `Exam bank start: ${cfg.bankStart}\nExam bank bonus: ${cfg.bankBonus}\nExam bank penalty: ${cfg.bankPenalty}\n`;
  if (cfg.smart !== 'off') out += `Exam smart: ${cfg.smart}\n`;
  if (cfg.smart === 'ratio') out += `Exam ratio: ${cfg.ratio.join(', ')}\n`;
  if (cfg.grading) {
    out += 'Exam grading: yes\n';
    out += `Exam points: ${cfg.points.join(', ')}\n`;
    if (cfg.partial) out += 'Exam partial: yes\n';
    if (cfg.penalty) out += `Exam penalty: ${cfg.penalty}\n`;
    if (cfg.pass) out += `Exam pass: ${cfg.pass}\n`;
    if (cfg.grades.length) out += `Exam grades: ${formatExamGrades(cfg.grades)}\n`;
  }
  if (cfg.topics.length) out += `Exam topics: ${formatExamTopics(cfg.topics)}\n`;
  if (cfg.confidence) {
    out += 'Exam confidence: yes\n';
    out += `Exam confidence weights: ${cfg.confWeights.join(', ')}\n`;
  }
  if (cfg.stages.length) {
    out += `Exam stages: ${formatExamStages(cfg.stages)}\n`;
    if (!cfg.stageLock) out += 'Exam stage lock: no\n';
  }
  return out;
}

function serializeMarkdown(model) {
  const seconds = Math.max(0, Math.min(180, Number.parseInt(model.seconds, 10) || 0));
  let out = `---\ntitle: ${oneLine(model.title) || 'Untitled quiz'}\n`;
  if (oneLine(model.description)) out += `description: ${oneLine(model.description)}\n`;
  out += `seconds_per_question: ${seconds}\nshuffle_questions: ${model.shuffle ? 'true' : 'false'}\n`;
  if (model.shuffleOptions) out += 'shuffle_options: true\n';
  const countdown = Math.max(0, Math.min(10, Number.parseInt(model.countdown, 10) || 0));
  const pause = Math.max(0, Math.min(60, Number.parseInt(model.pause, 10) || 0));
  if (countdown) out += `countdown_seconds: ${countdown}\n`;
  if (pause) out += `break_seconds: ${pause}\n`;
  if (/^[a-z0-9 -]{1,20}$/i.test(oneLine(model.animation)))
    out += `animation: ${oneLine(model.animation).toLowerCase()}\n`;
  const design = quizDesignName(model.design);
  if (design) out += `design: ${design}\n`;
  const examMinutes = Math.max(0, Math.min(600, Number.parseInt(model.examMinutes, 10) || 0));
  if (design && examMinutes) out += `exam_minutes: ${examMinutes}\n`;
  const examPool = design ? examPoolMode(model.examPool) : '';
  if (design) {
    out += `exam_pool: ${examPool}\n`;
    if (examPool === 'precise') out += `exam_mix: ${parseExamMix(model.examMix).join(', ')}\n`;
    out += examConfigLines(model.exam);
  }
  const pick = Math.max(0, Math.min(1000, Number.parseInt(model.pick, 10) || 0));
  if (pick && (!design || examPool === 'random')) out += `pick_questions: ${pick}\n`;
  if (model.revealEnd) out += 'reveal_answers: end\n';
  if (model.masteryMode) out += 'mastery_mode: true\n';
  if (model.redemption) out += 'redemption: on\n';
  out += gameLines(model.game);
  out += '---\n';
  for (const q of model.questions) {
    out += `\n## ${oneLine(q.prompt)}\n`;
    if (q.image) out += `![${oneLine(q.image.alt).replace(/[[\]]/g, '')}](img:${q.image.id})\n`;
    const right = [].concat(q.correct);
    if (isSpecial(q))
      out += [
        `> Type: ${q.kind}`,
        ...String(q.body || '')
          .split(/\r?\n/)
          .map(line => line.trimEnd())
          .filter(line => line.trim()),
      ].join('\n');
    else if (q.kind === 'text')
      out += (q.accepted || [])
        .map(answer => `= ${oneLine(answer).replace(/\|/g, '/')}`)
        .filter(line => line !== '= ')
        .join('\n');
    else
      out += q.options.map((option, index) => `- [${right.includes(index) ? 'x' : ' '}] ${oneLine(option)}`).join('\n');
    if (oneLine(q.topic)) out += `\n> Topic: ${oneLine(q.topic).replace(/^#/, '').slice(0, 40)}`;
    if (oneLine(q.explanation)) out += `\n> Explanation: ${oneLine(q.explanation)}`;
    out += '\n';
  }
  return out;
}

function plainToMarkdown(source) {
  const meta = {
    title: '',
    description: '',
    seconds: 20,
    shuffle: false,
    shuffleOptions: false,
    countdown: 0,
    pause: 0,
    animation: '',
  };
  const questions = [];
  let current = null;
  let target = 'prompt';
  for (const raw of source.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const start = line.match(/^(?:q(?:uestion)?\s*)?(\d{1,3})\s*[.):\-]\s+(.+)$/i);
    if (start) {
      current = { prompt: start[2], options: [], answers: [], accepted: [], explanation: '', topic: '' };
      questions.push(current);
      target = 'prompt';
      continue;
    }
    if (!current) {
      const head = line.match(
        /^(title|description|time|seconds|seconds_per_question|shuffle|shuffle[ _-]questions|shuffle[ _-]options|shuffle[ _-]variants|countdown|break|animation|design|exam[ _-]minutes|exam[ _-]time|exam[ _-]pool|exam[ _-]mode|exam[ _-]mix|exam[ _-]rule|exam[ _-]lives|exam[ _-]bank[ _-]start|exam[ _-]bank[ _-]bonus|exam[ _-]bank[ _-]penalty|exam[ _-]smart|exam[ _-]ratio|exam[ _-]grading|exam[ _-]points|exam[ _-]partial|exam[ _-]penalty|exam[ _-]pass|exam[ _-]grades|exam[ _-]topics|exam[ _-]confidence(?:[ _-]weights)?|exam[ _-]conf[ _-]weights|exam[ _-]stages|exam[ _-]stage[ _-]lock|mastery[ _-]mode|adhd[ _-]mode|pick[ _-]questions|pick|reveal[ _-]answers|reveal|streak[ _-]bonus|streak[ _-]cap|power-?ups|power-?up[ _-]uses|boost[ _-]multiplier|after[ _-]answer|points[ _-]correct|points[ _-]speed|points[ _-]wrong|points[ _-]blank|partial[ _-]credit)\s*[:=]\s*(.*)$/i
      );
      if (!head) continue;
      const key = head[1].toLowerCase().replace(/[\s-]+/g, '_');
      if (key === 'title') meta.title = head[2];
      else if (key === 'description') meta.description = head[2];
      else if (key === 'shuffle' || key === 'shuffle_questions')
        meta.shuffle = /^(yes|true|on|1)$/i.test(head[2].trim());
      else if (key === 'shuffle_options' || key === 'shuffle_variants')
        meta.shuffleOptions = /^(yes|true|on|1)$/i.test(head[2].trim());
      else if (key === 'animation') meta.animation = head[2].trim();
      else if (key === 'design') meta.design = head[2].trim();
      else if (key === 'exam_pool' || key === 'exam_mode') meta.examPool = head[2].trim();
      else if (key === 'exam_mix') meta.examMix = head[2].trim();
      else if (key === 'exam_minutes' || key === 'exam_time') {
        const value = Number.parseInt(head[2], 10);
        if (Number.isFinite(value)) meta.examMinutes = value;
      } else if (key.startsWith('exam_'))
        (meta.ex ||= {})[key === 'exam_confidence_weights' ? 'exam_conf_weights' : key] = head[2].trim();
      else if (key === 'mastery_mode' || key === 'adhd_mode')
        meta.masteryMode = /^(yes|true|on|1)$/i.test(head[2].trim());
      else if (key === 'redemption' || key === 'redemption_questions')
        meta.redemption = /^(yes|true|on|1)$/i.test(head[2].trim());
      else if (key === 'pick_questions' || key === 'pick') {
        const value = Number.parseInt(head[2], 10);
        if (Number.isFinite(value)) meta.pick = value;
      } else if (key === 'reveal_answers' || key === 'reveal')
        meta.revealEnd = /^(end|finish|after|at[ _-]?end)$/i.test(head[2].trim());
      else if (/^(streak|power|boost|after|points_|partial_credit)/.test(key))
        (meta.gm ||= {})[key.replace('power_up', 'powerup')] = head[2].trim();
      else if (key === 'countdown' || key === 'break') {
        const value = Number.parseInt(head[2], 10);
        if (Number.isFinite(value)) meta[key === 'break' ? 'pause' : 'countdown'] = value;
      } else {
        const value = Number.parseInt(head[2], 10);
        if (Number.isFinite(value)) meta.seconds = value;
      }
      continue;
    }
    // Typed answer: "Answer: =photosynthesis" (several: "Answer: =colour | color")
    const typed = line.match(/^(?:answer|ans|correct(?:\s+answers?)?)\s*[:\-]\s*=\s*(.+)$/i);
    if (typed) {
      current.accepted.push(...typed[1].split('|').map(oneLine).filter(Boolean));
      target = 'answer';
      continue;
    }
    // "Answer: B", or several correct answers: "Answer: A, C" / "A and C"
    const answer = line.match(
      /^(?:answer|ans|correct(?:\s+answers?)?)\s*[:=\-]\s*(\(?[A-La-l]\b\)?(?:\s*(?:,|;|&|\/|and)\s*\(?[A-La-l]\b\)?)*)/i
    );
    if (answer) {
      current.answers = [...new Set(answer[1].toUpperCase().match(/\b[A-L]\b/g))];
      target = 'answer';
      continue;
    }
    const topicLine = line.match(/^(?:topic|tag|section)\s*[:=]\s*(.*)$/i);
    if (topicLine) {
      current.topic = oneLine(topicLine[1]).replace(/^#/, '').slice(0, 40);
      target = 'topic';
      continue;
    }
    const why = line.match(/^(?:explanation|why|note)\s*[:=]\s*(.*)$/i);
    if (why) {
      current.explanation = why[1];
      target = 'explanation';
      continue;
    }
    const option = target !== 'explanation' && line.match(/^\(?([A-La-l])[.):]\s+(.+)$/);
    if (option) {
      current.options.push(option[2]);
      target = 'option';
      continue;
    }
    if (target === 'prompt') current.prompt += ` ${line}`;
    else if (target === 'option') current.options[current.options.length - 1] += ` ${line}`;
    else if (target === 'explanation') current.explanation += ` ${line}`;
  }
  if (!questions.length)
    throw new Error(
      'No questions found. Start each question with a number, like "1. Your question", or use ## headings.'
    );
  questions.forEach((q, index) => {
    if (q.accepted.length) {
      if (q.options.length)
        throw new Error(
          `Question ${index + 1}: use either options with "Answer: B" or a typed answer "Answer: =word", not both.`
        );
      return;
    }
    if (q.options.length < 2) throw new Error(`Question ${index + 1}: add at least 2 options, like "A. First answer".`);
    if (!q.answers.length)
      throw new Error(
        `Question ${index + 1}: add a line like "Answer: B" (or "Answer: A, C" for several correct answers).`
      );
    const missing = q.answers.find(letter => LETTERS.indexOf(letter) >= q.options.length);
    if (missing) throw new Error(`Question ${index + 1}: the answer ${missing} does not match any option.`);
  });
  return serializeMarkdown({
    ...meta,
    exam: parseExamConfig(meta.ex || {}),
    game: parseGame(meta.gm || {}),
    questions: questions.map(q =>
      q.accepted.length
        ? {
            kind: 'text',
            prompt: q.prompt,
            options: [],
            accepted: q.accepted,
            correct: [],
            explanation: q.explanation,
            topic: q.topic,
          }
        : {
            prompt: q.prompt,
            options: q.options,
            correct: q.answers.map(letter => LETTERS.indexOf(letter)).sort((a, b) => a - b),
            explanation: q.explanation,
            topic: q.topic,
          }
    ),
  });
}

function toPlainText(quiz) {
  let out = `Title: ${quiz.title}\n`;
  if (quiz.description) out += `Description: ${quiz.description}\n`;
  out += `Time: ${quiz.secondsPerQuestion}\n`;
  if (quiz.shuffleQuestions) out += 'Shuffle: yes\n';
  if (quiz.shuffleOptions) out += 'Shuffle options: yes\n';
  if (quiz.countdownSeconds) out += `Countdown: ${quiz.countdownSeconds}\n`;
  if (quiz.breakSeconds) out += `Break: ${quiz.breakSeconds}\n`;
  if (quiz.animation) out += `Animation: ${quiz.animation}\n`;
  if (quiz.design) {
    out += `Design: ${quiz.design}\n`;
    if (quiz.examMinutes) out += `Exam minutes: ${quiz.examMinutes}\n`;
    const poolMode = examPoolMode(quiz.examPool);
    out += `Exam pool: ${poolMode}\n`;
    if (poolMode === 'precise') out += `Exam mix: ${parseExamMix(quiz.examMix).join(', ')}\n`;
    out += examConfigPlainLines(quiz.exam);
  }
  if (quiz.pickQuestions && (!quiz.design || quiz.examPool === 'random'))
    out += `Pick questions: ${quiz.pickQuestions}\n`;
  if (quiz.revealEnd) out += 'Reveal answers: end\n';
  if (quiz.masteryMode) out += 'Mastery mode: yes\n';
  if (quiz.redemption) out += 'Redemption: yes\n';
  if (quiz.game?.streak) out += `Streak bonus: ${quiz.game.streak}\nStreak cap: ${quiz.game.cap}\n`;
  if (quiz.game?.powerups.length)
    out += `Power-ups: ${quiz.game.powerups.join(', ')}\nPower-up uses: ${quiz.game.uses}\nBoost multiplier: ${quiz.game.mult}\n`;
  if (quiz.game && quiz.game.after !== 'review') out += `After answer: ${quiz.game.after}\n`;
  for (const line of gameLines({ ...parseGame({}), pts: quiz.game?.pts || POINTS_DEFAULT })
    .split('\n')
    .filter(Boolean)) {
    const [key, value] = line.split(': ');
    out += `${key.charAt(0).toUpperCase()}${key.slice(1).replace(/_/g, ' ')}: ${value}\n`;
  }
  quiz.questions
    .filter(q => !isSpecial(q))
    .forEach((q, index) => {
      // the plain .txt format has only choice and typed questions
      out += `\n${index + 1}. ${q.prompt}\n`;
      if (isText(q)) out += `Answer: =${q.accepted.join(' | ')}\n`;
      else {
        q.options.forEach((option, optionIndex) => {
          out += `${LETTERS[optionIndex]}. ${option}\n`;
        });
        out += `Answer: ${correctOf(q)
          .map(index => LETTERS[index])
          .join(', ')}\n`;
      }
      if (q.topic) out += `Topic: ${q.topic}\n`;
      if (q.explanation) out += `Explanation: ${q.explanation}\n`;
    });
  return out;
}

// Example files for people learning the format: same sample quiz as the "Insert example" button, in both formats.
function downloadExample(kind) {
  const asTxt = kind === 'txt';
  const body = asTxt ? toPlainText(parseMarkdownQuiz(EXAMPLE_MARKDOWN)) : EXAMPLE_MARKDOWN;
  const url = URL.createObjectURL(
    new Blob([body], { type: asTxt ? 'text/plain;charset=utf-8' : 'text/markdown;charset=utf-8' })
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = asTxt ? 'example-quiz.txt' : 'example-quiz.md';
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  toast(`Example ${asTxt ? '.txt' : '.md'} file downloaded.`, 'success');
}

async function downloadSheet() {
  if (!builderGate()) return;
  let quiz;
  try {
    quiz = parseMarkdownQuiz($('#markdownInput').value);
  } catch (error) {
    toast(error.message, 'error');
    return;
  }
  if (quiz.type !== 'quiz') {
    toast('Only quizzes can be saved as Excel. Use Download .md.', 'error');
    return;
  }
  try {
    await ensureSheets();
  } catch (error) {
    toast(error.message, 'error');
    return;
  }
  downloadXLSX(currentFileName().replace(/\.md$/, '.xlsx'), quizToSheetRows(quiz), 'Quiz');
  const left = quiz.questions.filter(q => q.kind === 'hotspot').length;
  toast(
    left
      ? `Excel file downloaded without the ${left} tap-on-the-picture question${left === 1 ? '' : 's'}: they need the picture, so keep the .md file too.`
      : quiz.questions.some(q => q.image)
        ? 'Excel file downloaded. Pictures stay in the .md file only.'
        : 'Excel file downloaded. Edit it in Excel and import it again any time.',
    'success'
  );
}

function downloadText() {
  if (!builderGate()) return;
  let quiz;
  try {
    quiz = parseMarkdownQuiz($('#markdownInput').value);
  } catch (error) {
    toast(error.message, 'error');
    return;
  }
  if (quiz.type !== 'quiz') {
    toast('Only quizzes can be saved as .txt. Use Download .md.', 'error');
    return;
  }
  const url = URL.createObjectURL(new Blob([toPlainText(quiz)], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = currentFileName().replace(/\.md$/, '.txt');
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  const left = quiz.questions.filter(isSpecial).length;
  toast(
    left
      ? `Text file downloaded without ${left} question${left === 1 ? '' : 's'} of the newer types (order, match, poll and so on): the .txt format has only choice and typed questions. Use Download .md to keep everything.`
      : quiz.questions.some(q => q.image)
        ? 'Text file downloaded. Text files cannot hold images, so they were left out.'
        : 'Text file downloaded.',
    'success'
  );
}
