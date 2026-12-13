/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* ---------- Answers: one correct option, or several ("select all that apply") ----------
   A question has `correctIndexes` (sorted, always set by the parser) and `correctIndex` (the first one, kept for old code). It is a
   multiple-answer question when more than one option is correct. A player's answer, a "choice", is one option index for a normal question
   and a sorted list of indexes for a multiple-answer one. Scoring is all or nothing: the picked set must equal the correct set. */
const MAX_OPTIONS = 12; // answer options per question (letters A-L, see LETTERS in 04-plaintext.js)
const MAX_ACCEPTED = 10; // accepted spellings for a typed-answer question
// Typed-answer questions (`kind: 'text'`, .md lines starting with "= "): no options, `accepted` holds the right answers, a choice is a string.
const isText = q => q?.kind === 'text';
const QUIZ_DESIGNS = ['exam', 'exam-night'];
const quizDesignName = value => {
  const name = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-');
  return QUIZ_DESIGNS.includes(name) ? name : '';
};
const EXAM_DEFAULT_MIX = [10, 5, 5]; // 10 × 1-answer, 5 × 2-answer, 5 × 3-answer = 20 questions
const EXAM_DEFAULT_RATIO = [50, 30, 20]; // unseen %, missed %, review %
const EXAM_DEFAULT_POINTS = [1, 2, 3]; // points for 1-answer, 2-answer, 3-answer
const EXAM_DEFAULT_CONF = [2, -1, 1, 0, 0.5, 0]; // sureOk, sureBad, unsureOk, unsureBad, guessOk, guessBad
const examPoolMode = value => (/^random$/i.test(String(value ?? '').trim()) ? 'random' : 'precise');
function parseExamNums(value, len, defaults, min = 0, max = 1000, floats = false) {
  const parseOne = item => {
    const n = floats ? Number.parseFloat(item) : Number.parseInt(item, 10);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : 0;
  };
  if (Array.isArray(value)) {
    const nums = value.slice(0, len).map(parseOne);
    while (nums.length < len) nums.push(defaults[nums.length] ?? 0);
    return nums;
  }
  const raw = String(value ?? '').trim();
  if (!raw) return [...defaults];
  const parts = raw
    .split(/[\s,;/+]+/)
    .filter(Boolean)
    .slice(0, len)
    .map(parseOne);
  if (!parts.length) return [...defaults];
  while (parts.length < len) parts.push(0);
  return parts;
}
const parseExamMix = value => parseExamNums(value, 3, EXAM_DEFAULT_MIX, 0, 1000, false);
const examAnswerBucket = q => Math.min(3, Math.max(1, isText(q) ? 1 : correctOf(q).length));
const normTopic = value =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
function parseExamGrades(value) {
  if (Array.isArray(value))
    return value
      .filter(item => item && Number.isFinite(Number(item.min)) && String(item.label || '').trim())
      .map(item => ({
        min: Math.max(0, Math.min(100, Number(item.min))),
        label: String(item.label).trim().slice(0, 12),
      }))
      .sort((a, b) => b.min - a.min);
  const raw = String(value ?? '').trim();
  if (!raw) return [];
  const out = [];
  for (const part of raw.split(/[,;]+/)) {
    const match = part.trim().match(/^(\d{1,3})\s*[:=\-]\s*(.+)$/);
    if (match)
      out.push({ min: Math.max(0, Math.min(100, Number.parseInt(match[1], 10))), label: match[2].trim().slice(0, 12) });
  }
  return out.sort((a, b) => b.min - a.min);
}
const formatExamGrades = grades => (Array.isArray(grades) ? grades.map(g => `${g.min}:${g.label}`).join(', ') : '');
function parseExamTopics(value) {
  if (Array.isArray(value))
    return value
      .filter(item => item && String(item.topic || '').trim() && Number(item.count) > 0)
      .map(item => ({
        topic: String(item.topic).trim().slice(0, 40),
        count: Math.max(1, Math.min(1000, Number.parseInt(item.count, 10) || 1)),
      }));
  const raw = String(value ?? '').trim();
  if (!raw) return [];
  const out = [];
  for (const part of raw.split(/[,;]+/)) {
    const match = part.trim().match(/^(.+?)\s*[:=]\s*(\d{1,4})$/);
    if (match) {
      const topic = match[1].trim().replace(/^#/, '').slice(0, 40);
      const count = Math.max(1, Math.min(1000, Number.parseInt(match[2], 10) || 0));
      if (topic && count) out.push({ topic, count });
    }
  }
  return out;
}
const formatExamTopics = topics => (Array.isArray(topics) ? topics.map(t => `${t.topic}:${t.count}`).join(', ') : '');
function parseExamStages(value) {
  if (Array.isArray(value))
    return value
      .filter(item => item && Number(item.count) > 0)
      .map((item, idx) => ({
        name: String(item.name || `Stage ${idx + 1}`)
          .trim()
          .slice(0, 40),
        count: Math.max(1, Math.min(1000, Number.parseInt(item.count, 10) || 1)),
        minutes: Math.max(0, Math.min(600, Number.parseInt(item.minutes, 10) || 0)),
      }));
  const raw = String(value ?? '').trim();
  if (!raw) return [];
  const out = [];
  for (const part of raw.split(/[,;]+/)) {
    const bits = part.split(':').map(s => s.trim());
    if (bits.length >= 2) {
      const name = (bits[0] || `Stage ${out.length + 1}`).slice(0, 40);
      const count = Math.max(1, Math.min(1000, Number.parseInt(bits[1], 10) || 0));
      const minutes = Math.max(0, Math.min(600, Number.parseInt(bits[2] ?? '0', 10) || 0));
      if (count) out.push({ name, count, minutes });
    }
  }
  return out;
}
const formatExamStages = stages =>
  Array.isArray(stages) ? stages.map(s => `${s.name}:${s.count}:${s.minutes}`).join(', ') : '';
function parseExamConfig(meta = {}) {
  const clampInt = (v, min, max, fallback) => {
    const n = Number.parseInt(v, 10);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
  };
  const clampFloat = (v, min, max, fallback) => {
    const n = Number.parseFloat(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
  };
  const bool = (v, fallback = false) =>
    v === undefined || v === null || v === '' ? fallback : /^(true|yes|on|1)$/i.test(String(v).trim());
  const rawRule = String(meta.exam_rule ?? meta.rule ?? 'standard')
    .trim()
    .toLowerCase();
  const rule = rawRule === 'timebank' || rawRule === 'survival' ? rawRule : 'standard';
  const rawSmart = String(meta.exam_smart ?? meta.smart ?? 'off')
    .trim()
    .toLowerCase();
  const smart = rawSmart === 'norepeat' || rawSmart === 'ratio' ? rawSmart : 'off';
  const hasGradingKeys = Boolean(
    meta.exam_points || meta.exam_partial || meta.exam_penalty || meta.exam_pass || meta.exam_grades
  );
  const grading =
    meta.exam_grading !== undefined
      ? bool(meta.exam_grading)
      : meta.grading !== undefined
        ? Boolean(meta.grading)
        : hasGradingKeys;
  const grades = parseExamGrades(meta.exam_grades ?? meta.grades);
  return {
    rule,
    lives: clampInt(meta.exam_lives ?? meta.lives, 1, 20, 3),
    bankStart: clampInt(meta.exam_bank_start ?? meta.bankStart, 10, 3600, 90),
    bankBonus: clampInt(meta.exam_bank_bonus ?? meta.bankBonus, 0, 120, 10),
    bankPenalty: clampInt(meta.exam_bank_penalty ?? meta.bankPenalty, 0, 120, 5),
    smart,
    ratio: parseExamNums(meta.exam_ratio ?? meta.ratio, 3, EXAM_DEFAULT_RATIO, 0, 100, false),
    grading,
    points: parseExamNums(meta.exam_points ?? meta.points, 3, EXAM_DEFAULT_POINTS, 0, 1000, true),
    partial: bool(meta.exam_partial ?? meta.partial, false),
    penalty: clampFloat(meta.exam_penalty ?? meta.penalty, 0, 1000, 0),
    pass: clampInt(meta.exam_pass ?? meta.pass, 0, 100, 0),
    grades,
    topics: parseExamTopics(meta.exam_topics ?? meta.topics),
    confidence: bool(meta.exam_confidence ?? meta.confidence, false),
    confWeights: parseExamNums(meta.exam_conf_weights ?? meta.confWeights, 6, EXAM_DEFAULT_CONF, -100, 100, true),
    stages: parseExamStages(meta.exam_stages ?? meta.stages),
    stageLock: bool(meta.exam_stage_lock ?? meta.stageLock, true),
  };
}
const correctOf = q =>
  isText(q) || isSpecial(q)
    ? []
    : Array.isArray(q.correctIndexes) && q.correctIndexes.length
      ? q.correctIndexes
      : [q.correctIndex];
const isMulti = q => correctOf(q).length > 1;
// Network input is data: returns a clean choice, or null when it is not a valid answer for this question.
function cleanChoice(q, choice) {
  if (isSpecial(q)) return qkClean(q, choice);
  if (isText(q)) {
    const text = typeof choice === 'string' ? choice.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
    return text || null;
  }
  const count = q.options.length;
  const list = choiceList(choice);
  if (
    !list.length ||
    list.length > count ||
    !list.every(value => Number.isInteger(value) && value >= 0 && value < count)
  )
    return null;
  const set = [...new Set(list)].sort((a, b) => a - b);
  return isMulti(q) ? set : set.length === 1 ? set[0] : null;
}
function choiceOk(q, choice) {
  if (isSpecial(q)) return qkOk(q, choice);
  const clean = cleanChoice(q, choice);
  if (clean === null) return false;
  if (isText(q)) return typedMatches(q.accepted || [], clean); // exact text, or a number inside "9.8 ± 0.1" / "9.7..9.9"
  const picked = choiceList(clean);
  const right = correctOf(q);
  return picked.length === right.length && picked.every((value, index) => value === right[index]);
}
const answerText = q =>
  isSpecial(q)
    ? qkAnswerText(q)
    : isText(q)
      ? (q.accepted || []).map(qkRangeText).join(' / ')
      : correctOf(q)
          .map(index => q.options[index])
          .join(', ');
const answerLineHTML = q =>
  isSpecial(q)
    ? isScored(q)
      ? `The right answer: <strong>${richText(answerText(q))}</strong>.`
      : q.kind === 'open' && answerText(q)
        ? `A good answer: <strong>${richText(answerText(q))}</strong>.`
        : ''
    : `The correct answer${isMulti(q) ? 's are' : ' is'} <strong>${richText(answerText(q))}</strong>.`;
// Options that read the same (ignoring case, spacing and end punctuation) cannot be told apart. Returns groups of option indexes, e.g. [[1, 3]].
const sameOptionKey = text =>
  String(text ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[\s.!?,;:]+$/g, '')
    .trim();
function duplicateOptions(options) {
  const groups = new Map();
  options.forEach((text, index) => {
    const key = sameOptionKey(text);
    if (key) groups.set(key, [...(groups.get(key) || []), index]);
  });
  return [...groups.values()].filter(group => group.length > 1);
}

function parseFrontmatter(source) {
  const match = source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/);
  const metadata = {};
  let body = source;
  if (match) {
    body = source.slice(match[0].length);
    for (const line of match[1].split(/\r?\n/)) {
      const item = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*?)\s*$/);
      if (!item) continue;
      let value = item[2].trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
        value = value.slice(1, -1);
      metadata[item[1].toLowerCase()] = value;
    }
  }
  return { metadata, body };
}

function parseMarkdownQuiz(source) {
  if (typeof source !== 'string' || !source.trim()) throw new Error('The quiz is empty.');
  if (!looksMarkdown(source)) source = plainToMarkdown(source);
  // Embedded images (data: URIs) do not count towards the 250 KB text limit; each is capped on its own.
  const textLength = /data:(image|audio|video)\//.test(source)
    ? source.length -
      (source.match(/data:(?:image|audio|video)\/[^)\s]+/g) || []).reduce((sum, item) => sum + item.length, 0)
    : source.length;
  if (textLength > 250000) throw new Error('This quiz is larger than 250 KB. Please split it into smaller files.');
  if (source.length > 40000000) throw new Error('This file is larger than 40 MB. Please split it into smaller files.');
  const { metadata, body } = parseFrontmatter(source.replace(/^\uFEFF/, ''));
  const type = contentType(metadata.type);
  if (type === 'lesson') return parseLesson(metadata, body);
  if (type === 'flashcards') return parseFlashcards(metadata, body);
  if (type === 'tickets') return parseTickets(metadata, body);
  const headings = [...body.matchAll(/^##\s+(.+?)\s*$/gm)];
  if (!headings.length) throw new Error('No questions found. Add a question heading using ## Your question.');
  if (headings.length > 200) throw new Error('A quiz can contain up to 200 questions.');

  const questions = headings.map((heading, index) => {
    const start = heading.index + heading[0].length;
    const end = index + 1 < headings.length ? headings[index + 1].index : body.length;
    const section = body.slice(start, end).trim();
    const lines = section.split(/\r?\n/);
    const options = [];
    const accepted = [];
    const promptLines = [];
    let explanation = '';
    let topic = '';
    let image = null;
    // Other question types (js/02d-kinds.js): a "> Type:" line; their "- ..." lines are items and "= ..." lines are kept whole.
    const typeLine = lines.find(line => /^\s*>\s*Type:/i.test(line));
    const kind = typeLine ? qkKindName(typeLine.replace(/^\s*>\s*Type:/i, '')) : '';
    if (typeLine && !kind && !/^\s*>\s*Type:\s*(choice|multiple[ -]?choice|text|typed|number)\s*$/i.test(typeLine))
      throw new Error(
        `Question ${index + 1}: unknown type "${typeLine.replace(/^\s*>\s*Type:\s*/i, '').trim()}". Use poll, order, match, groups, blanks, open, cloud or hotspot.`
      );
    const items = [];
    const eqs = [];
    let groupsLine = '';
    for (const line of lines) {
      if (/^\s*>\s*Type:/i.test(line)) continue;
      if (kind) {
        const groupsMatch = line.match(/^\s*>\s*Groups:\s*(.*)$/i);
        if (groupsMatch) {
          groupsLine = groupsMatch[1];
          continue;
        }
        const item = line.match(/^\s*[-*]\s+(?:\[[ xX]\]\s+)?(.+?)\s*$/);
        if (item) {
          if (items.length < 40) items.push(item[1]);
          continue;
        }
        const eq = line.match(/^\s*=\s*(.+?)\s*$/);
        if (eq) {
          if (eqs.length < 10) eqs.push(eq[1]);
          continue;
        }
      }
      const option = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.+?)\s*$/);
      if (option) {
        options.push({ text: cleanText(option[2]), correct: option[1].toLowerCase() === 'x' });
        continue;
      }
      const typed = line.match(/^\s*=\s*(.+?)\s*$/);
      if (typed) {
        typed[1]
          .split('|')
          .map(text => cleanText(text).slice(0, 160))
          .filter(Boolean)
          .forEach(text => {
            if (!accepted.includes(text)) accepted.push(text);
          });
        continue;
      }
      const explanationMatch = line.match(/^\s*>\s*Explanation:\s*(.*)$/i);
      if (explanationMatch) {
        explanation = cleanText(explanationMatch[1]);
        continue;
      }
      const topicMatch = line.match(/^\s*>\s*Topic:\s*(.*)$/i);
      if (topicMatch) {
        topic = cleanText(topicMatch[1]).replace(/^#/, '').slice(0, 40);
        continue;
      }
      const imageLine = line.match(/^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/);
      if (imageLine) {
        if (image) throw new Error(`Question ${index + 1} can have only one image.`);
        image = parseImageRef(imageLine[1], imageLine[2], index + 1);
        continue;
      }
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('<!--')) promptLines.push(cleanText(trimmed.replace(/^>\s*/, '')));
    }
    let rawHeading = cleanText(heading[1]);
    if (!topic) {
      const inlineTag = rawHeading.match(/\s+#([A-Za-z0-9_\u00C0-\u024F\u0400-\u04FF-]{1,40})$/);
      if (inlineTag) {
        topic = inlineTag[1];
        rawHeading = rawHeading.slice(0, inlineTag.index).trim();
      }
    }
    const prompt = rawHeading + (promptLines.length ? ` ${promptLines.join(' ')}` : '');
    if (!prompt) throw new Error(`Question ${index + 1} has no text.`);
    if (kind) {
      const hidden = eqs.includes(QK_HIDDEN) || items.some(text => /=\s*\?\s*$/.test(text));
      return {
        ...qkBuild(kind, { prompt, items, eqs, groupsLine, image, hidden }, index + 1),
        explanation,
        topic,
        image,
      };
    }
    if (accepted.length) {
      if (options.length)
        throw new Error(`Question ${index + 1} mixes options and typed answers (= lines). Use one or the other.`);
      if (accepted.length > MAX_ACCEPTED)
        throw new Error(`Question ${index + 1} can accept up to ${MAX_ACCEPTED} typed answers.`);
      return {
        kind: 'text',
        prompt,
        options: [],
        accepted,
        correctIndex: -1,
        correctIndexes: [],
        multi: false,
        explanation,
        topic,
        image,
      };
    }
    if (options.length < 2 || options.length > MAX_OPTIONS)
      throw new Error(`Question ${index + 1} must have 2–${MAX_OPTIONS} options.`);
    if (options.some(option => !option.text)) throw new Error(`Question ${index + 1} has an empty option.`);
    const correctIndexes = options
      .map((option, optionIndex) => (option.correct ? optionIndex : -1))
      .filter(value => value >= 0);
    if (!correctIndexes.length)
      throw new Error(`Question ${index + 1} must mark at least one correct option with [x].`);
    return {
      prompt,
      options: options.map(option => option.text),
      correctIndex: correctIndexes[0],
      correctIndexes,
      multi: correctIndexes.length > 1,
      explanation,
      topic,
      image,
    };
  });

  const clampSeconds = (value, max) => {
    const n = Number.parseInt(value ?? '0', 10);
    return Number.isFinite(n) ? Math.max(0, Math.min(max, n)) : 0;
  };
  const rawSeconds = Number.parseInt(metadata.seconds_per_question ?? (type === 'passage' ? '0' : '20'), 10);
  const secondsPerQuestion = Number.isFinite(rawSeconds) ? Math.max(0, Math.min(180, rawSeconds)) : 20;
  return {
    type,
    passage: type === 'passage' ? parsePassageText(body, headings[0].index) : null,
    title: String(metadata.title || (type === 'passage' ? 'Untitled passage' : 'Untitled quiz'))
      .trim()
      .slice(0, 100),
    description: String(metadata.description || '')
      .trim()
      .slice(0, 220),
    secondsPerQuestion,
    shuffleQuestions: String(metadata.shuffle_questions || 'false').toLowerCase() === 'true',
    shuffleOptions: String(metadata.shuffle_options || 'false').toLowerCase() === 'true',
    // Pacing and animation, all optional: countdown before each question (0-10 s), automatic pause before the next one
    // (0 = wait for the teacher / the Next button, up to 60 s), and the name of a bundled animation pack ('' = the player's own setting).
    countdownSeconds: clampSeconds(metadata.countdown_seconds, 10),
    breakSeconds: clampSeconds(metadata.break_seconds, 60),
    animation:
      /^[a-z0-9 -]{1,20}$/i.test(String(metadata.animation || '').trim()) &&
      !/^(none|off|default)$/i.test(String(metadata.animation).trim())
        ? String(metadata.animation).trim().toLowerCase()
        : '',
    // `skin:` lines in older quiz files are ignored (custom skins were removed).
    // Quiz design (quiz type only): 'exam' / 'exam-night' play in exam mode (06d-exam.js); '' = the normal game screen.
    design: type === 'quiz' ? quizDesignName(metadata.design) : '',
    examMinutes: clampSeconds(metadata.exam_minutes, 600),
    // Exam question selection: 'precise' picks exact 1/2/3-answer counts (default 10, 5, 5 = 20); 'random' uses pick_questions from the whole pool.
    examPool: type === 'quiz' && quizDesignName(metadata.design) ? examPoolMode(metadata.exam_pool) : 'precise',
    examMix:
      type === 'quiz' && quizDesignName(metadata.design) ? parseExamMix(metadata.exam_mix) : [...EXAM_DEFAULT_MIX],
    exam: type === 'quiz' ? parseExamConfig(metadata) : parseExamConfig({}),
    // Question pool: each play (solo, homework, live room) takes this many random questions; 0 = all of them.
    pickQuestions: type === 'quiz' || type === 'passage' ? clampSeconds(metadata.pick_questions, 1000) : 0,
    // 'end': nothing is marked right or wrong until the player has finished every question (live: until the quiz ends).
    revealEnd: /^(end|finish|after|at[ _-]?end)$/i.test(String(metadata.reveal_answers || '').trim()),
    // Mastery mode: 5 questions at a time; missed questions return 2 cards later until mastered (solo, homework & live).
    masteryMode: /^(true|yes|on|1)$/i.test(String(metadata.mastery_mode || metadata.adhd_mode || '').trim()), // adhd_mode: older files
    // Redemption questions: at the end, another try at a few missed questions to win back their points (06-local-play.js, 07c-modes.js).
    redemption: /^(true|yes|on|1)$/i.test(String(metadata.redemption || metadata.redemption_questions || '').trim()),
    game: parseGame(metadata),
    questions,
  };
}
