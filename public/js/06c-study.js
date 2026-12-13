/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* 100% client-side Mastery Drill & Exam Ticket Memorizer (zero server requests, zero API keys, zero Cloudflare load).
   - Exam Tickets: 5/10-card micro-sprints, Classic flip OR optional Smart Write & Check (5-layer local NLP grader: EN/RU stemming,
     Damerau-Levenshtein + trigram fuzzy matching, deck IDF weighting, anchor-by-anchor coverage & step-order check, 1-tap override,
     optional browser voice dictation) OR Auto Fill-in-the-Blanks (Cloze), plus Simple re-queue OR FSRS Exam-Date Scheduler.
   - Mastery Drill: works on any normal quiz in 5-question micro-sprints; missed questions re-enter
     2 cards later and must be answered correctly twice to graduate. */

const MASTERY_PREFIX = 'skimquiz-mastery-';
const FSRS_PREFIX = 'skimquiz-fsrs-';
const TK_PREFS_KEY = 'skimquiz-tk-prefs';

function deckHash(title, count) {
  let h = 2166136261;
  const s = `${title || ''}|${count}`;
  for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h.toString(36);
}

const getMasteryMap = key => hwGet(MASTERY_PREFIX + key, {});
const saveMasteryMap = (key, map) => hwSet(MASTERY_PREFIX + key, map);
const getFsrsMap = key => hwGet(FSRS_PREFIX + key, {});
const saveFsrsMap = (key, map) => hwSet(FSRS_PREFIX + key, map);
const getTicketPrefs = () => ({ studyMode: 'classic', scheduler: 'simple', examDays: 0, ...hwGet(TK_PREFS_KEY, {}) });
const saveTicketPrefs = prefs => hwSet(TK_PREFS_KEY, prefs);

// Smart spaced insertion: places item `offset` positions ahead in queue without duplicating it if already queued soon.
function requeueAt(queue, item, offset) {
  const pos = Math.min(queue.length, Math.max(1, offset));
  queue.splice(pos, 0, item);
}

/* ==================== SMART LOCAL NLP TICKET GRADER (ZERO AI / ZERO API) ==================== */
const TK_STOPWORDS = new Set([
  // English filler & function words
  'i',
  'me',
  'my',
  'we',
  'our',
  'you',
  'your',
  'he',
  'she',
  'it',
  'its',
  'they',
  'them',
  'their',
  'a',
  'an',
  'the',
  'is',
  'am',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'have',
  'has',
  'had',
  'do',
  'does',
  'did',
  'will',
  'would',
  'could',
  'should',
  'can',
  'may',
  'might',
  'must',
  'to',
  'of',
  'in',
  'on',
  'at',
  'by',
  'for',
  'with',
  'about',
  'into',
  'from',
  'up',
  'down',
  'out',
  'over',
  'under',
  'and',
  'or',
  'but',
  'so',
  'if',
  'then',
  'than',
  'that',
  'this',
  'these',
  'those',
  'there',
  'here',
  'not',
  'no',
  'yes',
  'all',
  'any',
  'some',
  'such',
  'only',
  'just',
  'very',
  'really',
  'also',
  'too',
  'think',
  'guess',
  'maybe',
  'probably',
  'basically',
  'like',
  'something',
  'anything',
  'thing',
  'things',
  'stuff',
  'thats',
  'whats',
  'dont',
  'cant',
  'wont',
  'im',
  'ive',
  'etc',
  'eg',
  'ie',
  'vs',
  'versus',
  'what',
  'which',
  'who',
  'whom',
  'how',
  'when',
  'where',
  'why',
  'well',
  'now',
  'still',
  'more',
  'most',
  // Russian / Cyrillic filler & function words
  'я',
  'ты',
  'он',
  'она',
  'оно',
  'мы',
  'вы',
  'они',
  'мне',
  'мой',
  'моя',
  'наш',
  'ваш',
  'его',
  'её',
  'их',
  'это',
  'этот',
  'эта',
  'эти',
  'то',
  'тот',
  'та',
  'те',
  'так',
  'такой',
  'как',
  'что',
  'чтобы',
  'кто',
  'где',
  'когда',
  'и',
  'а',
  'но',
  'да',
  'или',
  'либо',
  'не',
  'ни',
  'же',
  'бы',
  'ли',
  'ну',
  'вот',
  'тут',
  'там',
  'уже',
  'ещё',
  'еще',
  'в',
  'во',
  'на',
  'с',
  'со',
  'по',
  'для',
  'из',
  'от',
  'до',
  'за',
  'под',
  'над',
  'при',
  'про',
  'без',
  'о',
  'об',
  'к',
  'ко',
  'у',
  'типа',
  'вроде',
  'наверное',
  'думаю',
  'кажется',
  'короче',
  'просто',
  'примерно',
  'вообще',
  'кстати',
  'все',
  'всё',
  'весь',
  'вся',
  'быть',
  'есть',
  'был',
  'была',
  'было',
  'были',
  'будет',
  'можно',
  'нужно',
  'надо',
  'потом',
  'далее',
]);

function tkStem(word) {
  if (word.length <= 3 || /\d/.test(word)) return word;
  // Cyrillic suffix stripping
  if (/[\u0400-\u04FF]/.test(word)) {
    const ru = word.replace(
      /(?:иями|ями|ами|овать|евать|ание|ение|ость|ого|его|ому|ему|ими|ыми|ая|яя|ое|ее|ые|ие|ов|ев|ей|ом|ем|ам|ям|ах|ях|ую|юю|ий|ый|ой|ать|ять|ить|[уяаоеыию])$/,
      ''
    );
    return ru.length >= 3 ? ru : word;
  }
  // English suffix stripping
  const en = word.replace(/(?:ation|ition|ments|ment|ness|able|ible|ings|ing|ied|ies|ed|er|or|al|ly|es|s)$/, '');
  return en.length >= 3 ? en : word;
}

function tkTokenize(text, keepStop = false) {
  const raw = String(text ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/['’`]/g, '');
  const matches = raw.match(/[a-z\u00C0-\u024F\u0400-\u04FF0-9]+(?:[./_-][a-z0-9]+)*/g) || [];
  const out = [];
  matches.forEach((word, pos) => {
    const isNum = /\d/.test(word);
    if (!keepStop && !isNum && (word.length < 2 || TK_STOPWORDS.has(word))) return;
    out.push({ raw: word, stem: tkStem(word), isNum, pos });
  });
  return out;
}

function tkDamerau(a, b) {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 3) return 4;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = best;
    }
  }
  return dp[m][n];
}

function tkTrigramDice(a, b) {
  if (a.length < 3 || b.length < 3) return 0;
  const grams = s => {
    const map = new Map();
    for (let i = 0; i <= s.length - 3; i += 1) {
      const g = s.slice(i, i + 3);
      map.set(g, (map.get(g) || 0) + 1);
    }
    return map;
  };
  const ga = grams(a);
  const gb = grams(b);
  let overlap = 0;
  for (const [g, count] of ga) overlap += Math.min(count, gb.get(g) || 0);
  return (2 * overlap) / (a.length - 2 + b.length - 2);
}

function tkWordSim(target, cand) {
  if (target.isNum || cand.isNum) return target.raw === cand.raw ? 1 : 0;
  if (target.stem === cand.stem || target.raw === cand.raw) return 1;
  const a = target.stem;
  const b = cand.stem;
  const maxLen = Math.max(a.length, b.length);
  const minLen = Math.min(a.length, b.length);
  if (minLen >= 4) {
    let pref = 0;
    while (pref < minLen && a[pref] === b[pref]) pref += 1;
    if (pref >= 4 && pref / maxLen >= 0.7) return 0.9;
  }
  if (minLen >= 4) {
    const dist = tkDamerau(a, b);
    if (dist <= 1) return 0.88;
    if (maxLen >= 7 && dist <= 2) return 0.8;
  }
  if (minLen >= 5) {
    const dice = tkTrigramDice(a, b);
    if (dice >= 0.52) return 0.72;
  }
  return 0;
}

function buildDeckIdf(tickets) {
  const df = new Map();
  const total = Math.max(1, tickets.length);
  for (const t of tickets) {
    const seen = new Set(
      tkTokenize(`${t.title || ''} ${(t.anchors || []).join(' ')} ${t.answer || ''}`).map(tok => tok.stem)
    );
    for (const stem of seen) df.set(stem, (df.get(stem) || 0) + 1);
  }
  const idf = new Map();
  for (const [stem, count] of df) idf.set(stem, Math.log(1 + total / (1 + count)) + 0.5);
  return idf;
}

function tkWeight(tok, idf) {
  const base = idf?.get(tok.stem) ?? 1.2;
  return tok.isNum ? base * 1.45 : tok.raw.length >= 6 ? base * 1.15 : base;
}

function gradeTicketAnswer(userText, ticket, idf = null, overrides = null) {
  const userTokens = tkTokenize(userText);
  const overrideSet = overrides instanceof Set ? overrides : new Set(overrides || []);
  const rawAnchors =
    ticket.anchors && ticket.anchors.length
      ? ticket.anchors
      : String(ticket.answer || '')
          .replace(/([.!?;\n])\s+/g, '$1\u0000')
          .split('\u0000')
          .map(s => s.trim())
          .filter(s => s.length >= 12)
          .slice(0, 6);

  const matchSet = targetTokens => {
    if (!targetTokens.length) return { score: 0, matched: [], firstPos: -1 };
    let totalW = 0;
    let hitW = 0;
    const matched = [];
    const positions = [];
    for (const target of targetTokens) {
      const w = tkWeight(target, idf);
      totalW += w;
      let bestSim = 0;
      let bestPos = -1;
      for (const cand of userTokens) {
        const sim = tkWordSim(target, cand);
        if (sim > bestSim) {
          bestSim = sim;
          bestPos = cand.pos;
          if (sim === 1) break;
        }
      }
      if (bestSim > 0) {
        hitW += w * bestSim;
        matched.push(target.raw);
        positions.push(bestPos);
      }
    }
    // Small bigram proximity bonus when consecutive anchor concepts appear near each other
    let bonus = 0;
    if (positions.length >= 2) {
      for (let i = 1; i < positions.length; i += 1) {
        if (positions[i] >= positions[i - 1] && positions[i] - positions[i - 1] <= 4) bonus += 0.05;
      }
    }
    const score = totalW > 0 ? Math.min(1, hitW / totalW + Math.min(0.12, bonus)) : 0;
    return { score, matched: [...new Set(matched)], firstPos: positions.length ? Math.min(...positions) : -1 };
  };

  const anchors = rawAnchors.map((text, index) => {
    const tokens = tkTokenize(text);
    const res = matchSet(tokens);
    const forced = overrideSet.has(index);
    const score = forced ? 1 : res.score;
    const status = score >= 0.55 ? 'hit' : score >= 0.25 ? 'partial' : 'missed';
    return { index, text, score, status, matched: res.matched, firstPos: res.firstPos, forced };
  });

  // Check step order among matched anchors
  const ordered = anchors.filter(a => a.status !== 'missed' && a.firstPos >= 0);
  let inversions = 0;
  for (let i = 0; i < ordered.length; i += 1) {
    for (let j = i + 1; j < ordered.length; j += 1) {
      if (ordered[i].firstPos > ordered[j].firstPos) inversions += 1;
    }
  }
  const outOfOrder = ordered.length >= 2 && inversions > 0;

  const fullTokens = tkTokenize(ticket.answer || '');
  const fullRes = matchSet(fullTokens);
  const anchorAvg = anchors.length ? anchors.reduce((sum, a) => sum + a.score, 0) / anchors.length : fullRes.score;
  const combined = anchors.length && fullTokens.length ? anchorAvg * 0.72 + fullRes.score * 0.28 : anchorAvg;
  const pct = Math.round(Math.max(0, Math.min(1, combined)) * 100);
  const hitCount = anchors.filter(a => a.status === 'hit').length;
  const partialCount = anchors.filter(a => a.status === 'partial').length;
  const suggestion = pct >= 75 ? 'good' : pct >= 40 ? 'shaky' : 'again';
  return {
    pct,
    anchors,
    hitCount,
    partialCount,
    totalAnchors: anchors.length,
    outOfOrder,
    fullPct: Math.round(fullRes.score * 100),
    suggestion,
    wordCount: userTokens.length,
  };
}

function buildTicketCloze(ticket, idf = null) {
  const text = String(ticket.answer || '');
  const words = [...text.matchAll(/[A-Za-z\u00C0-\u024F\u0400-\u04FF0-9]+(?:[./_-][A-Za-z0-9]+)*/g)];
  const scored = words
    .map((m, idx) => {
      const raw = m[0];
      const lower = raw.toLowerCase().replace(/ё/g, 'е');
      const isNum = /\d/.test(lower);
      if (!isNum && (lower.length < 4 || TK_STOPWORDS.has(lower))) return null;
      const tok = { raw: lower, stem: tkStem(lower), isNum };
      return {
        idx,
        start: m.index,
        end: m.index + raw.length,
        raw,
        tok,
        score: tkWeight(tok, idf) + (raw[0] === raw[0].toUpperCase() && m.index > 0 ? 0.35 : 0),
      };
    })
    .filter(Boolean);
  scored.sort((a, b) => b.score - a.score);
  const blanks = [];
  const usedStems = new Set();
  const maxBlanks = Math.min(6, Math.max(2, Math.floor(words.length / 8)));
  for (const item of scored) {
    if (blanks.length >= maxBlanks) break;
    if (usedStems.has(item.tok.stem)) continue;
    if (blanks.some(b => Math.abs(b.idx - item.idx) <= 2)) continue;
    usedStems.add(item.tok.stem);
    blanks.push(item);
  }
  blanks.sort((a, b) => a.start - b.start);
  return { text, blanks };
}

/* ==================== FSRS SPACED REPETITION SCHEDULER ==================== */
const DAY_MS = 86400000;
function fsrsRecall(card, atMs = Date.now()) {
  if (!card || !card.s) return 0;
  const elapsedDays = Math.max(0, (atMs - (card.last || atMs)) / DAY_MS);
  return Math.pow(1 + elapsedDays / (9 * Math.max(0.1, card.s)), -1);
}
function fsrsUpdate(card, rate, now = Date.now()) {
  const prev = card || { s: 0, d: 5, reps: 0, lapses: 0, last: now, due: now };
  const r = prev.s ? fsrsRecall(prev, now) : 0;
  let d = prev.d;
  let s = prev.s;
  let reps = prev.reps;
  let lapses = prev.lapses;
  if (rate === 'again') {
    lapses += 1;
    d = Math.min(10, d + 1.2);
    s = Math.max(0.25, prev.s ? prev.s * 0.35 : 0.4);
  } else if (rate === 'shaky') {
    reps += 1;
    d = Math.min(10, Math.max(1, d + 0.35));
    s = prev.s ? prev.s * (1.2 + (1 - r) * 0.8) : 1.2;
  } else {
    reps += 1;
    d = Math.max(1, d - 0.5);
    const gain = Math.max(1.4, (11 - d) * 0.32 * (1 + (1 - r) * 1.5));
    s = prev.s ? prev.s * gain : 3.0;
  }
  const intervalDays = rate === 'again' ? 0.01 : Math.max(0.5, s * 0.9);
  return {
    s: Number(s.toFixed(2)),
    d: Number(d.toFixed(2)),
    reps,
    lapses,
    last: now,
    due: now + intervalDays * DAY_MS,
  };
}

/* ==================== 1. EXAM TICKETS MEMORIZER ==================== */
function startLocalTickets(quiz) {
  stopLocalTimer();
  const key = deckHash(quiz.title, quiz.tickets.length);
  const prefs = getTicketPrefs();
  const studyMode = quiz.studyMode || prefs.studyMode || 'classic';
  const scheduler = quiz.scheduler || prefs.scheduler || 'simple';
  const examDays = quiz.examDays !== null && quiz.examDays !== undefined ? quiz.examDays : Number(prefs.examDays) || 0;
  state.localRun = {
    kind: 'tickets',
    quiz,
    key,
    idf: buildDeckIdf(quiz.tickets),
    mastery: getMasteryMap(key),
    fsrs: getFsrsMap(key),
    studyMode, // 'classic' | 'write' | 'cloze'
    scheduler, // 'simple' | 'fsrs'
    examDays,
    sprintSize: 5,
    mode: 'menu', // 'menu' | 'sprint' | 'exam' | 'done'
    queue: [],
    sprintTotal: 0,
    sprintDone: 0,
    stage: 0, // 0 = question, 1 = anchors revealed, 2 = full answer revealed
    current: null,
    draft: '',
    grade: null,
    overrides: new Set(),
    cloze: null,
    clozeInputs: [],
    clozeChecked: false,
    speech: null,
    defenseScores: [],
  };
  setView('play');
  $('#playModeLabel').textContent =
    studyMode === 'write'
      ? 'EXAM TICKET PRACTICE'
      : studyMode === 'cloze'
        ? 'EXAM TICKET · CLOZE'
        : 'EXAM TICKETS · MASTERY';
  renderTicketsView();
}

function ticketsMasteredCount(run) {
  return run.quiz.tickets.reduce((n, _, i) => n + (run.mastery[i] === 2 ? 1 : 0), 0);
}

function resetTicketCardState(run) {
  if (run.speech) {
    try {
      run.speech.stop();
    } catch {}
    run.speech = null;
  }
  run.stage = 0;
  run.draft = '';
  run.grade = null;
  run.overrides = new Set();
  run.cloze =
    run.studyMode === 'cloze' && run.current ? buildTicketCloze(run.quiz.tickets[run.current.index], run.idf) : null;
  run.clozeInputs = run.cloze ? run.cloze.blanks.map(() => '') : [];
  run.clozeChecked = false;
}

function startTicketSprint(run, size, forcedMode = '') {
  stopLocalTimer();
  if (forcedMode) {
    run.studyMode = forcedMode;
    saveTicketPrefs({ studyMode: run.studyMode, scheduler: run.scheduler, examDays: run.examDays });
  }
  $('#playModeLabel').textContent =
    run.studyMode === 'write'
      ? 'EXAM TICKET PRACTICE'
      : run.studyMode === 'cloze'
        ? 'EXAM TICKET · CLOZE'
        : 'EXAM TICKETS · MASTERY';
  run.sprintSize = size;
  run.defenseScores = [];
  const indices = run.quiz.tickets.map((_, i) => i);
  let pool;
  if (run.scheduler === 'fsrs') {
    const targetMs = Date.now() + (run.examDays > 0 ? run.examDays * DAY_MS : 0);
    pool = [...indices].sort((a, b) => fsrsRecall(run.fsrs[a], targetMs) - fsrsRecall(run.fsrs[b], targetMs));
  } else {
    const weak = indices.filter(i => run.mastery[i] !== 2);
    const rest = indices.filter(i => run.mastery[i] === 2);
    pool = weak.length ? weak : rest;
  }
  const chosen = (size > 0 ? pool.slice(0, size) : pool).map(i => ({ index: i, misses: 0 }));
  run.queue = chosen;
  run.sprintTotal = chosen.length;
  run.sprintDone = 0;
  run.mode = 'sprint';
  run.current = run.queue.shift() || null;
  resetTicketCardState(run);
  renderTicketsView();
}

function startRandomTicketExam(run) {
  stopLocalTimer();
  const unmastered = run.quiz.tickets.map((_, i) => i).filter(i => run.mastery[i] !== 2);
  const pool = unmastered.length ? unmastered : run.quiz.tickets.map((_, i) => i);
  const pick = pool[Math.floor(Math.random() * pool.length)];
  run.mode = 'exam';
  run.current = { index: pick, misses: 0 };
  resetTicketCardState(run);
  run.examEndsAt = Date.now() + 180 * 1000; // 3-minute oral-exam prep timer
  renderTicketsView();
}

function renderTicketsView() {
  const run = state.localRun;
  if (!run || run.kind !== 'tickets') return;
  const total = run.quiz.tickets.length;
  const mastered = ticketsMasteredCount(run);
  const pct = total ? Math.round((mastered / total) * 100) : 0;

  if (run.mode === 'menu') {
    stopLocalTimer();
    const weakCount = total - mastered;
    const avgExamRecall =
      run.scheduler === 'fsrs' && total
        ? Math.round(
            (run.quiz.tickets.reduce(
              (sum, _, i) => sum + fsrsRecall(run.fsrs[i], Date.now() + (run.examDays || 0) * DAY_MS),
              0
            ) /
              total) *
              100
          )
        : null;
    $('#playStage').innerHTML = `<div class="play-card">
      <div class="play-progress-row"><span>EXAM TICKET DECK</span><span>${mastered} / ${total} MASTERED (${pct}%)</span></div>
      <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
      <h2 class="play-question">${escapeHTML(run.quiz.title)}</h2>
      <p class="muted">${weakCount ? `${weakCount} ticket${weakCount === 1 ? '' : 's'} left to master.` : 'Every ticket is mastered! Pick a mode to refresh or simulate an exam.'}${avgExamRecall !== null ? ` Predicted recall${run.examDays ? ` in ${run.examDays}d` : ''}: <strong>${avgExamRecall}%</strong>.` : ' Missed tickets return 2 cards later; shaky ones return 5 cards later.'}</p>
      <div class="actions" style="margin-top:10px">
        <button class="button button-primary" id="tkStartDefense">Exam Ticket Practice (Write &amp; Check)</button>
        <button class="button" id="tkStartCloze">Fill-in-the-Blanks (Auto Cloze)</button>
        <button class="button" id="tkExamSim">Oral Exam Draw (3 min prep)</button>
      </div>
      <div class="actions" style="margin-top:8px">
        <button class="button" data-tk-sprint="5">5-ticket flip sprint</button>
        <button class="button" data-tk-sprint="10">10-ticket flip sprint</button>
        <button class="button" data-tk-sprint="0">All ${weakCount || total} tickets</button>
      </div>
      <div class="ticket-opts" style="margin-top:12px">
        <div>
          <label class="field" for="tkSchedMode" style="margin-top:0">Memory scheduler</label>
          <select id="tkSchedMode" style="width:100%">
            <option value="simple"${run.scheduler === 'simple' ? ' selected' : ''}>Simple re-queue (+2 / +5)</option>
            <option value="fsrs"${run.scheduler === 'fsrs' ? ' selected' : ''}>FSRS Spaced Repetition (Exam-date aware)</option>
          </select>
        </div>
        <div id="tkExamDaysWrap"${run.scheduler === 'fsrs' ? '' : ' hidden'}>
          <label class="field" for="tkExamDays" style="margin-top:0">Exam in (days, 0 = today)</label>
          <input type="number" id="tkExamDays" min="0" max="365" step="1" value="${run.examDays || 0}" style="width:100%">
        </div>
        ${mastered || Object.keys(run.fsrs || {}).length ? '<div style="display:flex;align-items:flex-end"><button class="small-button" id="tkReset">Reset mastery</button></div>' : ''}
      </div>
    </div>`;
    $('#tkStartDefense')?.addEventListener('click', () => startTicketSprint(run, 5, 'write'));
    $('#tkStartCloze')?.addEventListener('click', () => startTicketSprint(run, 5, 'cloze'));
    $('#tkSchedMode')?.addEventListener('change', e => {
      run.scheduler = e.target.value;
      saveTicketPrefs({ studyMode: run.studyMode, scheduler: run.scheduler, examDays: run.examDays });
      renderTicketsView();
    });
    $('#tkExamDays')?.addEventListener('input', e => {
      run.examDays = Math.max(0, Math.min(365, Number.parseInt(e.target.value, 10) || 0));
      saveTicketPrefs({ studyMode: run.studyMode, scheduler: run.scheduler, examDays: run.examDays });
    });
    $$('[data-tk-sprint]').forEach(btn =>
      btn.addEventListener('click', () => startTicketSprint(run, Number(btn.dataset.tkSprint), 'classic'))
    );
    $('#tkExamSim')?.addEventListener('click', () => startRandomTicketExam(run));
    $('#tkReset')?.addEventListener('click', () => {
      if (!window.confirm('Reset mastery and FSRS progress for this ticket deck?')) return;
      run.mastery = {};
      run.fsrs = {};
      saveMasteryMap(run.key, run.mastery);
      saveFsrsMap(run.key, run.fsrs);
      renderTicketsView();
    });
    return;
  }

  if (run.mode === 'done' || !run.current) {
    stopLocalTimer();
    const weakLeft = total - mastered;
    const avgCov = run.defenseScores.length
      ? Math.round(run.defenseScores.reduce((sum, v) => sum + v, 0) / run.defenseScores.length)
      : null;
    $('#playStage').innerHTML = `<div class="play-card result-hero">
      <div class="result-score">${avgCov !== null ? `${avgCov}%` : `${pct}%`}</div>
      <h2>${run.studyMode === 'write' ? 'Exam ticket practice complete!' : 'Sprint complete!'}</h2>
      <p>${avgCov !== null ? `Average answer coverage: <strong>${avgCov}%</strong> across ${run.defenseScores.length} checked ticket${run.defenseScores.length === 1 ? '' : 's'}. ` : ''}You mastered <strong>${mastered} of ${total}</strong> tickets in <strong>${escapeHTML(run.quiz.title)}</strong>.</p>
      <div class="actions" style="justify-content:center;margin-top:8px">
        ${weakLeft ? `<button class="button button-primary" id="tkNextSprint">Next ${Math.min(run.sprintSize || 5, weakLeft)} tickets →</button>` : ''}
        <button class="button" id="tkBackMenu">Deck overview</button>
      </div>
    </div>`;
    $('#tkNextSprint')?.addEventListener('click', () => startTicketSprint(run, run.sprintSize || 5, run.studyMode));
    $('#tkBackMenu')?.addEventListener('click', () => {
      run.mode = 'menu';
      renderTicketsView();
    });
    return;
  }

  const item = run.current;
  const ticket = run.quiz.tickets[item.index];
  const isExam = run.mode === 'exam';
  const sprintPct = isExam ? 100 : Math.round((run.sprintDone / Math.max(1, run.sprintTotal)) * 100);
  const hasAnchors = ticket.anchors && ticket.anchors.length > 0;
  const canSpeak = typeof window !== 'undefined' && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);

  let interactiveHTML = '';
  if (run.studyMode === 'write') {
    interactiveHTML += `<div class="ticket-write">
      <textarea id="tkUserInput" rows="4" maxlength="4000" placeholder="Type everything you remember (typos & casual wording are fine)...">${escapeHTML(run.draft)}</textarea>
      <div class="actions" style="margin-top:6px">
        <button type="button" class="button button-primary" id="tkCheckAnswer">Check my answer</button>
        ${canSpeak ? `<button type="button" class="small-button" id="tkVoiceBtn">${run.speech ? 'Stop dictation' : 'Speak answer'}</button>` : ''}
      </div>
    </div>`;
    if (run.grade) {
      const g = run.grade;
      const tone = g.pct >= 75 ? 'is-ok' : g.pct >= 40 ? 'is-mid' : 'is-bad';
      interactiveHTML += `<div class="ticket-grade ${tone}">
        <div class="ticket-grade-head">
          <strong>Coverage: ${g.pct}%</strong>
          <span>${g.hitCount} of ${g.totalAnchors} key points covered${g.partialCount ? ` · ${g.partialCount} partial` : ''}${g.outOfOrder ? ' · Out of order' : ''}</span>
        </div>
        <ul class="ticket-check-list">${g.anchors
          .map(
            a => `
          <li class="tk-a-${a.status}">
            <span class="tk-a-badge">${a.status === 'hit' ? '✓' : a.status === 'partial' ? '~' : '✗'}</span>
            <div class="tk-a-body">
              <div>${escapeHTML(a.text)}</div>
              ${a.matched.length ? `<div class="muted" style="font-size:12px">Matched: ${escapeHTML(a.matched.slice(0, 6).join(', '))}</div>` : ''}
            </div>
            ${a.status !== 'hit' ? `<button type="button" class="small-button" data-tk-override="${a.index}">Count as covered</button>` : a.forced ? '<span class="muted" style="font-size:12px">Overridden</span>' : ''}
          </li>`
          )
          .join('')}
        </ul>
      </div>`;
    }
  } else if (run.studyMode === 'cloze' && run.cloze) {
    const { text, blanks } = run.cloze;
    let html = '';
    let pos = 0;
    blanks.forEach((b, idx) => {
      html += escapeHTML(text.slice(pos, b.start));
      const val = run.clozeInputs[idx] || '';
      let cls = 'tk-cloze-in';
      let hint = '';
      if (run.clozeChecked) {
        const userTok = tkTokenize(val, true)[0];
        const ok = userTok && tkWordSim(b.tok, userTok) >= 0.72;
        cls += ok ? ' is-ok' : ' is-bad';
        if (!ok) hint = `<span class="tk-cloze-ans">(${escapeHTML(b.raw)})</span>`;
      }
      html += `<input type="text" class="${cls}" data-tk-cloze="${idx}" value="${escapeHTML(val)}" placeholder="…" size="${Math.max(6, Math.min(18, b.raw.length + 2))}" aria-label="Blank ${idx + 1}">${hint}`;
      pos = b.end;
    });
    html += escapeHTML(text.slice(pos));
    interactiveHTML = `<div class="ticket-cloze"><div class="fb-label">FILL IN THE BLANKS</div><p class="tk-cloze-p">${html}</p><div class="actions" style="margin-top:8px"><button type="button" class="button button-primary" id="tkCheckCloze">Check blanks</button></div></div>`;
  }

  const anchorsHTML =
    hasAnchors && run.stage >= 1 && !run.grade
      ? `<div class="ticket-anchors"><div class="fb-label">MEMORY ANCHORS</div><ul>${ticket.anchors.map(a => `<li>${escapeHTML(a)}</li>`).join('')}</ul></div>`
      : '';
  const answerHTML =
    run.stage >= 2
      ? `<div class="ticket-answer"><div class="fb-label">FULL ANSWER</div><p>${escapeHTML(ticket.answer).replace(/\n/g, '<br>')}</p></div>`
      : '';

  const rec = run.grade?.suggestion || '';
  let controls = '';
  if (run.stage === 0) {
    controls = `${hasAnchors ? '<button class="button" id="tkShowAnchors">Show memory anchors (hint)</button>' : ''}<button class="button${run.studyMode === 'classic' ? ' button-primary' : ''}" id="tkShowAnswer">Reveal full answer</button>`;
  } else if (run.stage === 1) {
    controls = '<button class="button button-primary" id="tkShowAnswer">Reveal full answer</button>';
  } else if (isExam) {
    controls =
      '<button class="button" id="tkDrawAnother">Draw another ticket</button><button class="button button-primary" id="tkMarkMastered">Mark mastered &amp; draw next</button><button class="small-button" id="tkBackMenu">Deck overview</button>';
  } else {
    controls = `<button class="button ${rec === 'again' ? 'button-primary' : 'button-danger-soft'}" data-tk-rate="again">${run.scheduler === 'fsrs' ? 'Blank (review soon)' : 'Blank (back in 2)'}</button>
      <button class="button${rec === 'shaky' ? ' button-primary' : ''}" data-tk-rate="shaky">${run.scheduler === 'fsrs' ? 'Shaky' : 'Shaky (back in 5)'}</button>
      <button class="button${!rec || rec === 'good' ? ' button-primary' : ''}" data-tk-rate="good">Nailed it ✓</button>`;
  }

  const cardFsrs = run.scheduler === 'fsrs' ? run.fsrs[item.index] : null;
  const rightMeta = isExam
    ? '<span id="tkExamTimer">3:00 prep</span>'
    : cardFsrs
      ? `Recall: ${Math.round(fsrsRecall(cardFsrs) * 100)}% · ${mastered}/${total}`
      : `${mastered}/${total} mastered`;

  $('#playStage').innerHTML = `<div class="play-card">
    <div class="play-progress-row"><span>${isExam ? `EXAM DRAW · TICKET #${item.index + 1}` : `SPRINT ${run.sprintDone}/${run.sprintTotal} · TICKET #${item.index + 1}`}</span><span>${rightMeta}</span></div>
    <div class="progress-track"><div class="progress-fill" style="width:${sprintPct}%"></div></div>
    <h2 class="play-question">${escapeHTML(ticket.title)}</h2>
    ${mediaHTML(ticket.image)}
    ${interactiveHTML}
    ${anchorsHTML}
    ${answerHTML}
    <div class="actions" style="margin-top:8px">${controls}</div>
  </div>`;
  hydrateMedia($('#playStage'));

  if (isExam && run.examEndsAt && run.stage < 2) {
    const el = $('#tkExamTimer');
    tickSeconds(state, 'localTimer', run.examEndsAt, sec => {
      if (state.localRun !== run || run.mode !== 'exam') return false;
      if (el?.isConnected) {
        const m = Math.floor(sec / 60);
        const s = String(sec % 60).padStart(2, '0');
        el.textContent = sec > 0 ? `${m}:${s} prep` : 'Time to speak!';
      }
      if (sec <= 0) return false;
    });
  } else {
    stopLocalTimer();
  }

  $('#tkUserInput')?.addEventListener('input', e => {
    run.draft = e.target.value;
  });
  $('#tkCheckAnswer')?.addEventListener('click', () => {
    run.grade = gradeTicketAnswer(run.draft, ticket, run.idf, run.overrides);
    run.stage = 2;
    renderTicketsView();
  });
  $('#tkVoiceBtn')?.addEventListener('click', () => {
    if (run.speech) {
      try {
        run.speech.stop();
      } catch {}
      run.speech = null;
      renderTicketsView();
      return;
    }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return;
    const recObj = new SR();
    recObj.continuous = true;
    recObj.interimResults = false;
    recObj.lang = document.documentElement.lang || navigator.language || 'en-US';
    recObj.onresult = ev => {
      let chunk = '';
      for (let i = ev.resultIndex; i < ev.results.length; i += 1) chunk += ev.results[i][0].transcript + ' ';
      run.draft = `${run.draft} ${chunk}`.trim();
      const box = $('#tkUserInput');
      if (box) box.value = run.draft;
    };
    recObj.onend = () => {
      run.speech = null;
      const btn = $('#tkVoiceBtn');
      if (btn) btn.textContent = 'Speak answer';
    };
    run.speech = recObj;
    recObj.start();
    const btn = $('#tkVoiceBtn');
    if (btn) btn.textContent = 'Stop dictation';
  });
  $$('[data-tk-override]').forEach(btn =>
    btn.addEventListener('click', () => {
      run.overrides.add(Number(btn.dataset.tkOverride));
      run.grade = gradeTicketAnswer(run.draft, ticket, run.idf, run.overrides);
      renderTicketsView();
    })
  );
  $$('[data-tk-cloze]').forEach(input =>
    input.addEventListener('input', e => {
      run.clozeInputs[Number(e.target.dataset.tkCloze)] = e.target.value;
    })
  );
  $('#tkCheckCloze')?.addEventListener('click', () => {
    run.clozeChecked = true;
    run.stage = 2;
    renderTicketsView();
  });
  $('#tkShowAnchors')?.addEventListener('click', () => {
    run.stage = 1;
    renderTicketsView();
  });
  $('#tkShowAnswer')?.addEventListener('click', () => {
    run.stage = 2;
    renderTicketsView();
  });
  $('#tkBackMenu')?.addEventListener('click', () => {
    run.mode = 'menu';
    renderTicketsView();
  });
  $('#tkDrawAnother')?.addEventListener('click', () => startRandomTicketExam(run));
  $('#tkMarkMastered')?.addEventListener('click', () => {
    run.mastery[item.index] = 2;
    if (run.scheduler === 'fsrs') {
      run.fsrs[item.index] = fsrsUpdate(run.fsrs[item.index], 'good');
      saveFsrsMap(run.key, run.fsrs);
    }
    saveMasteryMap(run.key, run.mastery);
    startRandomTicketExam(run);
  });
  $$('[data-tk-rate]').forEach(btn =>
    btn.addEventListener('click', () => {
      const rate = btn.dataset.tkRate;
      if (run.grade) run.defenseScores.push(run.grade.pct);
      if (run.scheduler === 'fsrs') {
        run.fsrs[item.index] = fsrsUpdate(run.fsrs[item.index], rate);
        saveFsrsMap(run.key, run.fsrs);
      }
      if (rate === 'again') {
        run.mastery[item.index] = 0;
        item.misses += 1;
        requeueAt(run.queue, item, 2);
      } else if (rate === 'shaky') {
        run.mastery[item.index] = 1;
        requeueAt(run.queue, item, 5);
      } else {
        run.mastery[item.index] = 2;
        run.sprintDone += 1;
      }
      saveMasteryMap(run.key, run.mastery);
      run.current = run.queue.shift() || null;
      resetTicketCardState(run);
      if (!run.current) run.mode = 'done';
      renderTicketsView();
    })
  );
}

/* ==================== 2. MASTERY DRILL (ANY QUIZ, 5 AT A TIME) ==================== */
function startMasteryDrill(quizOrRecord) {
  stopLocalTimer();
  let quiz;
  try {
    quiz = typeof quizOrRecord.raw === 'string' ? parseMarkdownQuiz(quizOrRecord.raw) : quizOrRecord;
  } catch (error) {
    toast(error.message, 'error');
    return;
  }
  if (quiz.type === 'tickets') return startLocalTickets(quiz);
  if (quiz.type !== 'quiz' && quiz.type !== 'passage') return startLocalQuiz(quiz);
  // Mastery Drill repeats multiple-choice and typed questions; polls, ordering, matching and the other types are left out here.
  if (quiz.questions?.some(isSpecial)) {
    quiz = { ...quiz, questions: quiz.questions.filter(q => !isSpecial(q)) };
    if (!quiz.questions.length) {
      toast('Mastery Drill uses multiple-choice and typed questions, and this quiz has none.', 'error');
      return;
    }
  }

  const questions = prepareQuizQuestions(quiz, { all: true }); // a memory drill uses the whole question pool
  const chunkSize = 5;
  state.localRun = {
    kind: 'drill',
    quiz,
    all: questions,
    chunkSize,
    chunkStart: 0,
    queue: [],
    chunkTotal: 0,
    chunkMastered: 0,
    totalMastered: 0,
    selected: null,
    locked: false,
    current: null,
  };
  setView('play');
  $('#playModeLabel').textContent = 'MASTERY DRILL · 5 AT A TIME';
  loadNextDrillChunk(state.localRun);
}

function loadNextDrillChunk(run) {
  const slice = run.all.slice(run.chunkStart, run.chunkStart + run.chunkSize);
  if (!slice.length) {
    renderDrillComplete(run);
    return;
  }
  run.queue = slice.map(q => ({ q, hits: 0, need: 1 }));
  run.chunkTotal = slice.length;
  run.chunkMastered = 0;
  run.current = run.queue.shift();
  renderDrillQuestion();
}

function renderDrillQuestion() {
  const run = state.localRun;
  if (!run || run.kind !== 'drill') return;
  if (!run.current) {
    run.chunkStart += run.chunkSize;
    if (run.chunkStart >= run.all.length) return renderDrillComplete(run);
    const left = run.all.length - run.chunkStart;
    $('#playStage').innerHTML = `<div class="play-card result-hero">
      <div class="result-score">✓</div>
      <h2>5 mastered! Take a quick breath.</h2>
      <p>${run.totalMastered} of ${run.all.length} questions mastered in <strong>${escapeHTML(run.quiz.title)}</strong>.</p>
      <button class="button button-primary" id="drillNextChunk">Next ${Math.min(run.chunkSize, left)} questions →</button>
    </div>`;
    $('#drillNextChunk').addEventListener('click', () => loadNextDrillChunk(run));
    return;
  }

  run.selected = null;
  run.locked = false;
  const item = run.current;
  const question = item.q;
  const pct = Math.round((run.chunkMastered / Math.max(1, run.chunkTotal)) * 100);
  const retryBadge = item.need > 1 ? ` · Retry (${item.hits}/${item.need})` : '';

  $('#playStage').innerHTML = `<div class="play-card">
    <div class="play-progress-row"><span>SPRINT ${run.chunkMastered}/${run.chunkTotal} MASTERED${retryBadge}</span><span>${run.totalMastered}/${run.all.length} TOTAL</span></div>
    <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
    ${passageFoldHTML(run.quiz)}
    <h2 class="play-question">${richText(question.prompt)}</h2>
    ${mediaHTML(question.image)}
    ${question.multi ? '<div class="multi-hint" id="multiHint">Select all that apply</div>' : ''}
    ${isText(question) ? typedInputHTML('drillTyped') : `<div class="play-options${question.options.length > 6 ? ' dense' : ''}">${question.options.map((option, index) => `<button class="play-option" data-drill-option="${index}"${question.multi ? ' aria-pressed="false"' : ''}><span class="option-letter">${String.fromCharCode(65 + index)}</span><span class="play-option-copy">${richText(option)}</span></button>`).join('')}</div>`}
    <div id="drillFeedback"></div>
    <div class="play-bottom"><span class="timer-chip">∞ No timer · Focus mode</span><button class="button button-primary" id="drillContinue" disabled>Check answer</button></div>
  </div>`;
  hydrateMedia($('#playStage'));

  $$('[data-drill-option]').forEach(btn =>
    btn.addEventListener('click', () => {
      if (run.locked) return;
      const idx = Number(btn.dataset.drillOption);
      if (question.multi) {
        const picked = new Set(choiceList(run.selected));
        if (picked.has(idx)) picked.delete(idx);
        else picked.add(idx);
        run.selected = picked.size ? [...picked].sort((a, b) => a - b) : null;
        const hint = $('#multiHint');
        if (hint)
          hint.textContent = run.selected
            ? `${run.selected.length} selected · select all that apply`
            : 'Select all that apply';
      } else run.selected = idx;
      const picks = choiceList(run.selected);
      $$('[data-drill-option]').forEach(b => {
        const on = picks.includes(Number(b.dataset.drillOption));
        b.classList.toggle('selected', on);
        if (question.multi) b.setAttribute('aria-pressed', String(on));
      });
      $('#drillContinue').disabled = run.selected === null;
    })
  );

  const typedBox = $('#drillTyped');
  if (typedBox) {
    typedBox.addEventListener('input', () => {
      if (run.locked) return;
      run.selected = typedBox.value.trim() ? typedBox.value : null;
      $('#drillContinue').disabled = run.selected === null;
    });
    typedBox.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        $('#drillContinue').click();
      }
    });
    typedBox.focus({ preventScroll: true });
  }

  $('#drillContinue').addEventListener('click', () => {
    if (run.locked || run.selected === null) return;
    run.locked = true;
    const ok = choiceOk(question, run.selected);
    sqResultSound(ok);
    if (typedBox) {
      typedBox.disabled = true;
      typedBox.classList.add(ok ? 'ok' : 'bad');
    }
    $$('[data-drill-option]').forEach(b => {
      const o = Number(b.dataset.drillOption);
      b.disabled = true;
      b.classList.toggle('correct', correctOf(question).includes(o));
      b.classList.toggle('incorrect', choiceList(run.selected).includes(o) && !correctOf(question).includes(o));
    });
    const fb = $('#drillFeedback');
    const exp = question.explanation ? ` ${richText(question.explanation)}` : '';
    if (ok) {
      item.hits += 1;
      if (item.hits >= item.need) {
        run.chunkMastered += 1;
        run.totalMastered += 1;
        fb.className = 'answer-feedback good';
        fb.innerHTML = `Mastered!${exp}`;
      } else {
        requeueAt(run.queue, item, 2);
        fb.className = 'answer-feedback good';
        fb.innerHTML = `Good! One more right answer to lock it in.${exp}`;
      }
    } else {
      item.hits = 0;
      item.need = 2; // missed question must be answered correctly twice to master
      requeueAt(run.queue, item, 2);
      fb.className = 'answer-feedback bad';
      fb.innerHTML = `We'll bring this back in 2 cards. ${answerLineHTML(question)}${exp}`;
    }
    const nextBtn = $('#drillContinue');
    nextBtn.disabled = false;
    nextBtn.textContent = 'Next →';
    nextBtn.onclick = () => {
      run.current = run.queue.shift() || null;
      renderDrillQuestion();
    };
  });
}

function renderDrillComplete(run) {
  sqSound('finish');
  run.score = run.all.length * 1000;
  $('#playStage').innerHTML = `<div class="play-card result-hero">
    <div class="result-score">100%</div>
    <h2>All ${run.all.length} questions mastered!</h2>
    <p>You locked in every question in <strong>${escapeHTML(run.quiz.title)}</strong>.</p>
    ${
      run.homework
        ? ''
        : `<div class="actions" style="justify-content:center;margin-top:8px">
      <button class="button button-primary" id="drillAgain">Drill again</button>
      <button class="button" id="drillDone">Back to dashboard</button>
    </div>`
    }
  </div>`;
  if (run.homework) {
    homeworkFinish(run);
    return;
  }
  $('#drillAgain')?.addEventListener('click', () => startMasteryDrill(run.quiz));
  $('#drillDone')?.addEventListener('click', () => {
    state.localRun = null;
    setView('dashboard');
  });
}
