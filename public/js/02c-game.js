/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* ---------- Streaks, power-ups and answer feedback ----------
   Shared by solo play, homework (it plays solo) and live rooms. Everything here is optional: a quiz without the frontmatter keys
   below plays exactly as before. Power-ups change points only, never accuracy. The host's browser is the referee in live rooms. */
const POWERUPS = [
  { id: 'boost', label: 'Boost', icon: 'boost' },
  { id: 'shield', label: 'Shield', icon: 'shield' },
  { id: 'speed', label: 'Speed Lock', icon: 'bolt' },
];
const QUICK_MS = 2000; // Quick mode: how long the marked answer stays before the next question
const GAME_KEY_LINE =
  /^(streak_bonus|streak_cap|powerups|powerup_uses|boost_multiplier|after_answer|points_correct|points_speed|points_wrong|points_blank|partial_credit)\s*:/i;

/* ---------- Points: one rule for every question of the quiz ----------
   points_correct  points for a right answer (0-10000, default 500)
   points_speed    most extra points for answering fast; only when there is a timer (0-10000, default 500, 0 = off)
   points_wrong    points taken away for a wrong answer (0-10000, default 0)
   points_blank    points taken away when time runs out with no answer (0-10000, default 0)
   partial_credit  select-all questions: a partly right answer earns its share of points_correct (default off)
   A player's total never goes below 0. Streak bonus and Boost only add to a right answer. */
const POINTS_DEFAULT = { correct: 500, speed: 500, wrong: 0, blank: 0, partial: false };
const POINT_PRESETS = {
  game: { label: 'Game', note: '500 a right answer, up to 500 more for speed', pts: { ...POINTS_DEFAULT } },
  test: {
    label: 'Simple test',
    note: '1 point per right answer, nothing else',
    pts: { correct: 1, speed: 0, wrong: 0, blank: 0, partial: false },
  },
  negative: {
    label: 'Negative marking',
    note: '+4 right, −1 wrong, 0 blank (discourages guessing)',
    pts: { correct: 4, speed: 0, wrong: 1, blank: 0, partial: false },
  },
  partial: {
    label: 'Partial credit',
    note: '10 per question, select-all answers earn their share',
    pts: { correct: 10, speed: 0, wrong: 0, blank: 0, partial: true },
  },
};
const isOn = value => /^(yes|true|on|1)$/i.test(String(value ?? '').trim());
const samePoints = (a, b) =>
  a.correct === b.correct &&
  a.speed === b.speed &&
  a.wrong === b.wrong &&
  a.blank === b.blank &&
  a.partial === b.partial;
const pointsPreset = pts => Object.keys(POINT_PRESETS).find(id => samePoints(POINT_PRESETS[id].pts, pts)) || 'custom';
const fmtPts = n => (n < 0 ? `−${Math.abs(n).toLocaleString()}` : `+${n.toLocaleString()}`);
const addPoints = (score, gained) => Math.max(0, (Number(score) || 0) + gained);

// Share of a select-all question that is right: (right picks − wrong picks) / right options, never below 0. 1 = fully right.
function partialCredit(question, choice) {
  if (typeof isSpecial === 'function' && isSpecial(question)) return qkPart(question, choice); // order, match, groups, blanks
  if (isText(question) || choice == null) return 0;
  const right = correctOf(question);
  const picks = choiceList(choice);
  if (right.length < 2 || !picks.length) return 0;
  const hits = picks.filter(index => right.includes(index)).length;
  return Math.max(0, (hits - (picks.length - hits)) / right.length);
}

// Short line for players and the host, e.g. "+4 right · −1 wrong". Empty for the default rule.
function pointsRuleText(game) {
  const p = game?.pts;
  if (!p || samePoints(p, POINTS_DEFAULT)) return '';
  return [
    `+${p.correct} right`,
    p.speed ? `up to +${p.speed} for speed` : '',
    p.wrong ? `−${p.wrong} wrong` : '',
    p.blank ? `−${p.blank} no answer` : '',
    p.partial ? 'partial credit on select-all' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

const clampInt = (value, lo, hi, fallback) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
};

// Frontmatter keys: streak_bonus (points per answer in a row after the first, 0 = off), streak_cap (2-10), powerups (boost, shield, speed),
// powerup_uses (1-3 of each), boost_multiplier (2-3), after_answer (review | quick | student).
function parseGame(meta = {}) {
  const names = String(meta.powerups || '')
    .toLowerCase()
    .split(/[\s,]+/);
  const after = String(meta.after_answer || '')
    .trim()
    .toLowerCase();
  return {
    streak: clampInt(meta.streak_bonus, 0, 200, 0),
    cap: clampInt(meta.streak_cap, 2, 10, 5),
    powerups: POWERUPS.map(item => item.id).filter(id => names.includes(id)),
    uses: clampInt(meta.powerup_uses, 1, 3, 1),
    mult: clampInt(meta.boost_multiplier, 2, 3, 2),
    after: after === 'quick' || after === 'student' ? after : 'review',
    pts: {
      correct: clampInt(meta.points_correct, 0, 10000, POINTS_DEFAULT.correct),
      speed: clampInt(meta.points_speed, 0, 10000, POINTS_DEFAULT.speed),
      wrong: clampInt(meta.points_wrong, 0, 10000, POINTS_DEFAULT.wrong),
      blank: clampInt(meta.points_blank, 0, 10000, POINTS_DEFAULT.blank),
      partial: isOn(meta.partial_credit),
    },
  };
}
// The game without streaks or power-ups but with the quiz's own points (used when answers are hidden until the end).
const plainGame = game => ({ ...parseGame({}), pts: { ...(game?.pts || POINTS_DEFAULT) } });

// Only the lines that differ from the defaults, so a plain quiz stays plain.
function gameLines(game) {
  if (!game) return '';
  let out = '';
  if (game.streak) {
    out += `streak_bonus: ${game.streak}\n`;
    if (game.cap !== 5) out += `streak_cap: ${game.cap}\n`;
  }
  if (game.powerups.length) {
    out += `powerups: ${game.powerups.join(', ')}\n`;
    if (game.uses !== 1) out += `powerup_uses: ${game.uses}\n`;
    if (game.powerups.includes('boost') && game.mult !== 2) out += `boost_multiplier: ${game.mult}\n`;
  }
  if (game.after !== 'review') out += `after_answer: ${game.after}\n`;
  const p = game.pts || POINTS_DEFAULT;
  if (p.correct !== POINTS_DEFAULT.correct) out += `points_correct: ${p.correct}\n`;
  if (p.speed !== POINTS_DEFAULT.speed) out += `points_speed: ${p.speed}\n`;
  if (p.wrong) out += `points_wrong: ${p.wrong}\n`;
  if (p.blank) out += `points_blank: ${p.blank}\n`;
  if (p.partial) out += 'partial_credit: on\n';
  return out;
}

const gameUsed = game => Boolean(game && (game.streak || game.powerups.length || game.after !== 'review'));
// Shield only protects a streak, so it is not offered when the streak bonus is off.
const offeredPowerups = game => game.powerups.filter(id => id !== 'shield' || game.streak);
const armedList = armed => Object.keys(armed || {}).filter(id => armed[id]);
const ico = (name, cls = '') => `<svg class="ico ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

function newPlayState(game) {
  const left = {};
  for (const id of game.powerups) left[id] = game.uses;
  return { streak: 0, left, right: 0, total: 0 };
}

// The one scoring function (solo, homework, live and student-paced rooms). Updates `ps` (streak, uses left, accuracy). `armed` lists
// the power-ups the player armed; ones that are not in the room or already used up are ignored. Every armed power-up is spent after
// the question. `part` is the partial-credit share (0-1) of a select-all answer that is not fully right; see partialCredit.
// `gained` can be negative (points_wrong / points_blank); callers add it with addPoints so a total never drops below 0.
function scoreAnswer(game, ps, { answered, ok, elapsed, duration, armed, part = 0, neutral = false }) {
  const pts = game.pts || POINTS_DEFAULT;
  // Poll, open answer, word cloud: no points, no streak change, not counted for accuracy.
  if (neutral)
    return {
      ok: false,
      neutral: true,
      answered,
      base: 0,
      speed: 0,
      streakBonus: 0,
      boost: false,
      mult: 1,
      shield: false,
      partial: 0,
      penalty: 0,
      gained: 0,
      streak: ps.streak,
      left: { ...ps.left },
      right: ps.right,
      total: ps.total,
    };
  const use = (Array.isArray(armed) ? armed : []).filter(
    (id, i, all) => game.powerups.includes(id) && (ps.left[id] || 0) > 0 && all.indexOf(id) === i
  );
  const r = {
    ok,
    answered,
    base: 0,
    speed: 0,
    streakBonus: 0,
    boost: false,
    mult: 1,
    shield: false,
    partial: 0,
    penalty: 0,
    gained: 0,
  };
  ps.total += 1;
  if (ok) {
    ps.right += 1;
    ps.streak += 1;
    const locked = use.includes('speed') && duration > 0;
    r.base = pts.correct;
    r.speed = duration && pts.speed ? Math.round(pts.speed * Math.max(0, 1 - (locked ? 0 : elapsed) / duration)) : 0;
    r.streakBonus = game.streak ? game.streak * (Math.min(ps.streak, game.cap) - 1) : 0;
    r.boost = use.includes('boost');
    r.mult = r.boost ? game.mult : 1;
    r.gained = (r.base + r.speed + r.streakBonus) * r.mult;
  } else {
    if (answered && pts.partial && part > 0) {
      // Partly right: its share of the points, no speed or streak bonus, no penalty. It still counts as a miss for accuracy.
      r.partial = part;
      r.gained = Math.round(pts.correct * part);
    } else {
      r.penalty = answered ? pts.wrong : pts.blank;
      r.gained = -r.penalty;
    }
    if (use.includes('shield')) r.shield = true;
    else ps.streak = 0;
  }
  for (const id of use) ps.left[id] -= 1;
  return { ...r, streak: ps.streak, left: { ...ps.left }, right: ps.right, total: ps.total };
}

/* ---------- Question screen pieces ---------- */
function gameHeadHTML(game, ps, score) {
  if (!game.streak && score == null) return '';
  return `<div class="game-head"><strong>${score == null ? '' : `${Number(score).toLocaleString()} pts`}</strong>${game.streak ? `<span class="streak-chip">${ico('streak', 'ico-s')} Streak ${ps.streak}</span>` : ''}</div>`;
}

const gameSlotsHTML = game => (gameUsed(game) ? '<div id="puBox"></div><div id="afterBox"></div>' : '');

function powerupPanelHTML(game, ps, armed, timed) {
  const ids = offeredPowerups(game);
  if (!ids.length) return '';
  const on = armedList(armed);
  const notes = {
    boost: `Boost ×${game.mult}: scores ×${game.mult} if you are right`,
    shield: 'Shield: keeps your streak if you miss',
    speed: 'Speed Lock: counts as instant for the speed bonus',
  };
  const buttons = ids
    .map(id => {
      const left = ps.left[id] || 0;
      const usable = left > 0 && (id !== 'speed' || timed);
      const status = on.includes(id)
        ? 'Armed'
        : id === 'speed' && !timed
          ? 'No timer'
          : left > 0
            ? `${left} left`
            : 'Used';
      const label = id === 'boost' ? `Boost ×${game.mult}` : POWERUPS.find(item => item.id === id).label;
      return `<button type="button" class="pu-btn${on.includes(id) ? ' armed' : ''}" data-pu="${id}" aria-pressed="${on.includes(id)}"${usable ? '' : ' disabled'}>${ico(POWERUPS.find(item => item.id === id).icon)}<span class="pu-name">${label}</span><span class="pu-status">${status}</span></button>`;
    })
    .join('');
  const note = on.length
    ? `Armed: ${on.map(id => notes[id]).join('. ')}.`
    : 'Tap a power-up to arm it before you answer. Each one is spent after this question.';
  return `<div class="pu-box"><div class="pu-title"><span class="fb-label">POWER-UPS</span><span class="fb-sub">${game.uses === 1 ? 'Single use · ' : ''}score only</span></div><div class="pu-grid" style="--n:${ids.length}">${buttons}</div><div class="pu-note">${note}</div></div>`;
}

function afterChoice() {
  try {
    return localStorage.getItem('skimquiz-after') === 'quick' ? 'quick' : 'review';
  } catch {
    return 'review';
  }
}
const afterMode = game => (game.after === 'student' ? afterChoice() : game.after);

function afterPickerHTML(mode, live = false) {
  const button = (id, name, text) =>
    `<button type="button" class="after-btn${mode === id ? ' on' : ''}" data-after="${id}" aria-pressed="${mode === id}"><strong>${name}</strong><span>${text}</span></button>`;
  return `<div class="pu-box"><div class="pu-title"><span class="fb-label">AFTER EACH ANSWER</span><span class="fb-sub">${live ? 'Your teacher lets you choose' : 'Your choice'}</span></div><div class="after-grid">${button('review', 'Review', 'Tap Next when ready')}${button('quick', 'Quick', 'No pause, auto-advance')}</div></div>`;
}

// Fills #puBox / #afterBox after the question screen is drawn. `armed` is the question's own object (the caller resets it per question);
// `locked()` stops changes once the answer is sent.
function mountGameControls(game, ps, armed, timed, locked = () => false, live = false) {
  const box = $('#puBox');
  if (box) {
    const draw = () => {
      box.innerHTML = powerupPanelHTML(game, ps, armed, timed);
    };
    box.addEventListener('click', event => {
      const button = event.target.closest('[data-pu]');
      if (!button || locked() || !((ps.left[button.dataset.pu] || 0) > 0)) return;
      armed[button.dataset.pu] = !armed[button.dataset.pu];
      if (armed[button.dataset.pu]) sqSound('powerup');
      draw();
    });
    draw();
  }
  const after = $('#afterBox');
  if (after && game.after === 'student') {
    const draw = () => {
      after.innerHTML = afterPickerHTML(afterChoice(), live);
    };
    after.addEventListener('click', event => {
      const button = event.target.closest('[data-after]');
      if (!button) return;
      try {
        localStorage.setItem('skimquiz-after', button.dataset.after);
      } catch {
        /* the choice just lasts for this screen */
      }
      draw();
    });
    draw();
  }
}

/* ---------- After the answer: Review and Quick ---------- */
// Typed-answer questions: `v.accepted` lists the right answers, `v.picked` is the typed text.
const typedInputHTML = id =>
  `<div class="typed-answer"><input type="text" id="${id}" class="typed-input" maxlength="160" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" placeholder="Type your answer" aria-label="Your answer"></div>`;
function typedReviewHTML(v, big) {
  const typed = v.answered && typeof v.picked === 'string' ? v.picked : '';
  const ok = typed && (v.accepted || []).some(answer => normText(answer) === normText(typed));
  const mine = typed
    ? `<div class="fb-opt${big ? ' fb-big' : ''} ${ok ? 'ok' : 'bad'}"><span class="fb-opt-text">${escapeHTML(typed)}</span><span class="fb-tag">${ico(ok ? 'check' : 'x', 'ico-s')} Your answer</span></div>`
    : '';
  return `${mine}${ok ? '' : `<div class="fb-opt${big ? ' fb-big' : ''} ok"><span class="fb-opt-text">${escapeHTML((v.accepted || []).join(' / '))}</span><span class="fb-tag">${ico('check', 'ico-s')} Correct</span></div>`}`;
}
function reviewOptionsHTML(v, big) {
  if (v.kind && typeof qkChoiceText === 'function') {
    // Other question types (js/02d-kinds.js): what the player answered and the right answer, as text.
    const mine = v.answered ? qkChoiceText(v.q || v, v.picked) : 'No answer';
    return `<div class="fb-opt${big ? ' fb-big' : ''}${v.r?.neutral ? '' : v.r?.ok ? ' ok' : ' bad'}"><span class="fb-opt-text"><b>Your answer:</b> ${richText(mine)}</span></div>${v.answerLine ? `<div class="fb-opt ok${big ? ' fb-big' : ''}"><span class="fb-opt-text"><b>${v.r?.neutral ? 'A good answer' : 'Right answer'}:</b> ${richText(v.answerLine)}</span></div>` : ''}`;
  }
  if (Array.isArray(v.accepted)) return typedReviewHTML(v, big);
  const rights = v.correct || [v.correctIndex];
  const picks = choiceList(v.picked);
  return v.options
    .map((text, index) => {
      const right = rights.includes(index);
      const mine = v.answered && picks.includes(index);
      const tag = right
        ? `${ico('check', 'ico-s')} ${mine ? 'Your answer' : 'Correct'}`
        : mine
          ? `${ico('x', 'ico-s')} Your answer`
          : '';
      return `<div class="fb-opt${big ? ' fb-big' : ''}${right ? ' ok' : mine ? ' bad' : ''}"><span class="option-letter">${String.fromCharCode(65 + index)}</span><span class="fb-opt-text">${richText(text)}</span>${tag ? `<span class="fb-tag">${tag}</span>` : ''}</div>`;
    })
    .join('');
}

const powerupsLeftHTML = (game, r) => {
  const ids = offeredPowerups(game);
  return ids.length
    ? `<div class="fb-left"><span>Power-ups left</span><strong>${ids.map(id => `${POWERUPS.find(item => item.id === id).label} ×${r.left[id] || 0}`).join(' · ')}</strong></div>`
    : '';
};

// Review mode. v = { who, qn, total, prompt, options, correctIndex, picked, answered, explanation, r, game, score, place, of, next: {id, label} | null, note }
function answerReviewHTML(v) {
  const { r, game } = v;
  const title = r.neutral
    ? v.answered
      ? 'Answer saved'
      : 'Time is up'
    : r.ok
      ? 'Correct!'
      : r.partial
        ? 'Partly right'
        : v.answered
          ? 'Not quite'
          : 'Time is up';
  const sub = r.ok
    ? [game.streak ? `${r.streak} in a row` : '', r.boost ? 'Boost used' : ''].filter(Boolean).join(' · ')
    : 'Take a moment to see why.';
  const how = r.ok
    ? [`${r.base} correct`, r.speed ? `${r.speed} speed` : '', r.streakBonus ? `${r.streakBonus} streak` : '']
        .filter(Boolean)
        .join(' + ') + (r.boost ? `, then Boost ×${r.mult}` : '')
    : [
        r.partial ? `${Math.round(r.partial * 100)}% of the points for a partly right answer` : '',
        r.penalty ? `${fmtPts(-r.penalty)} for ${v.answered ? 'a wrong answer' : 'no answer'}` : '',
        game.streak && !r.shield ? 'A wrong answer resets your streak.' : '',
      ]
        .filter(Boolean)
        .join(' · ');
  const percent = r.total ? Math.round((r.right / r.total) * 100) : 0;
  return `<div class="play-card fb">
    <div class="play-progress-row"><span>${escapeHTML(v.who)}</span><span>QUESTION ${v.qn} / ${v.total}</span></div>
    <div class="fb-head"><span class="fb-mark ${r.ok ? 'ok' : 'bad'}">${ico(r.ok ? 'check' : 'x')}</span><div><h2 class="fb-title">${title}</h2>${sub ? `<div class="fb-sub">${sub}</div>` : ''}</div></div>
    <div class="fb-q">${richText(v.prompt)}</div>
    <div class="fb-opts">${reviewOptionsHTML(v, false)}</div>
    ${v.explanation ? `<div class="fb-card"><div class="fb-label">WHY</div><div>${richText(v.explanation)}</div></div>` : ''}
    ${r.shield ? `<div class="fb-shield">${ico('shield-check')}<div><strong>Shield used</strong><div>${r.streak ? `Your streak stays at ${r.streak} in a row.` : 'Your streak was not at risk.'}</div></div></div>` : ''}
    <div class="fb-card"><div class="fb-score"><strong>${fmtPts(r.gained)}</strong><span><b>Score ${Number(v.score).toLocaleString()}</b>${v.place ? ` · ${ordinal(v.place)} of ${v.of}` : ''}</span></div>${how ? `<div class="fb-sub">${how}</div>` : ''}</div>
    <div class="fb-card"><div><b>Accuracy: ${r.right} of ${r.total} correct · ${percent}%</b></div>${game.powerups.length ? `<div class="fb-sub">${r.shield ? 'Shield saved your streak, not your accuracy.' : 'Power-ups change points only, never accuracy.'}</div>` : ''}</div>
    ${v.extra || ''}
    ${powerupsLeftHTML(game, r)}
    ${v.next ? `<button class="button button-primary fb-next" id="${v.next.id}">${v.next.label}</button>` : `<p class="fb-sub" id="liveNextNote">${v.note || ''}</p>`}
  </div>`;
}

// Quick mode: the question screen again, answers marked, then the next question after QUICK_MS (see runQuickBar).
// `v.ms` overrides the time (host-paced rooms use the host's pause; 0 = no bar, the teacher moves on).
function answerQuickHTML(v) {
  const { r, game } = v;
  const ms = v.ms ?? QUICK_MS;
  return `<div class="play-card fb">
    <div class="play-progress-row"><span>QUESTION ${v.qn} / ${v.total}</span><span>Answered</span></div>
    <div class="progress-track"><div class="progress-fill" style="width:${(v.qn / v.total) * 100}%"></div></div>
    ${gameHeadHTML(game, { streak: r.streak }, v.score)}
    <h2 class="play-question">${richText(v.prompt)}</h2>
    <div class="fb-opts">${reviewOptionsHTML(v, true)}</div>
    <div class="fb-quick-line"><span>${r.shield ? `${ico('shield-check')} Shield kept your streak` : r.ok ? `${game.streak ? `${r.streak} in a row` : 'Correct'}${r.boost ? ` · Boost ×${r.mult}` : ''}` : r.partial ? 'Partly right' : v.answered ? 'Not quite' : 'Time is up'}</span><strong>${fmtPts(r.gained)}</strong></div>
    <div class="quick-bar">${ms > 0 ? '<div class="progress-track slim"><div class="progress-fill" id="quickFill" style="width:0%"></div></div>' : ''}<div class="fb-sub quick-note"><span id="quickNote">${ms > 0 ? `Next question in ${Math.ceil(ms / 1000)} s` : 'Next question is coming up…'}</span><span>Quick mode</span></div></div>
  </div>`;
}

// Fills #quickFill over `ms`, then calls `done`. Returns the interval id so the caller can keep it in its own timer slot (it is cleared
// with the rest when the screen changes). If the screen was replaced, the bar is gone and the timer stops itself without calling `done`.
function runQuickBar(done, ms = QUICK_MS) {
  const endAt = Date.now() + ms;
  let lastSec = -1;
  const timer = window.setInterval(() => {
    const fill = $('#quickFill');
    if (!fill) {
      window.clearInterval(timer);
      return;
    }
    const left = Math.max(0, endAt - Date.now());
    fill.style.width = `${(1 - left / ms) * 100}%`;
    const sec = Math.ceil(left / 1000);
    if (sec !== lastSec) {
      lastSec = sec;
      const note = $('#quickNote');
      if (note) note.textContent = `Next question in ${sec} s`;
    }
    if (left <= 0) {
      window.clearInterval(timer);
      done();
    }
  }, 500);
  return timer;
}

/* ---------- Host options (#roomGame in index.html) ---------- */
let gamePanel = null;
const defaultPanel = () => ({
  streakOn: false,
  step: 50,
  cap: 5,
  boost: false,
  shield: false,
  speed: false,
  uses: 1,
  mult: 2,
  after: 'review',
  pts: { ...POINTS_DEFAULT },
});
const gameToPanel = game => ({
  streakOn: game.streak > 0,
  step: game.streak || 50,
  cap: game.cap,
  boost: game.powerups.includes('boost'),
  shield: game.powerups.includes('shield'),
  speed: game.powerups.includes('speed'),
  uses: game.uses,
  mult: game.mult,
  after: game.after,
  pts: { ...(game.pts || POINTS_DEFAULT) },
});
const panelToGame = p =>
  parseGame({
    streak_bonus: p.streakOn ? p.step : 0,
    streak_cap: p.cap,
    powerups: [p.boost && 'boost', p.shield && 'shield', p.speed && 'speed'].filter(Boolean).join(','),
    powerup_uses: p.uses,
    boost_multiplier: p.mult,
    after_answer: p.after,
    points_correct: p.pts.correct,
    points_speed: p.pts.speed,
    points_wrong: p.pts.wrong,
    points_blank: p.pts.blank,
    partial_credit: p.pts.partial ? 'on' : 'off',
  });

// What the rule means for one question, in plain words, so the teacher sees the effect of the numbers.
function pointsExplain(p) {
  const right = p.speed
    ? `A right answer earns ${p.correct.toLocaleString()} to ${(p.correct + p.speed).toLocaleString()} points (faster = more; with no timer, ${p.correct.toLocaleString()}).`
    : `A right answer earns ${p.correct.toLocaleString()} point${p.correct === 1 ? '' : 's'}.`;
  const wrong = p.wrong ? ` A wrong answer loses ${p.wrong.toLocaleString()}.` : ' A wrong answer earns 0.';
  const blank = p.blank ? ` No answer loses ${p.blank.toLocaleString()}.` : '';
  const partial = p.partial
    ? ' On select-all questions a partly right answer earns its share (for example 2 of 3 right picks and no wrong ones = two thirds).'
    : '';
  const guess = p.wrong
    ? ` A random guess on a 4-option question is worth ${((p.correct - 3 * p.wrong) / 4).toFixed(2).replace(/\.00$/, '')} points on average.`
    : '';
  return `${right}${wrong}${blank}${partial}${guess} Totals never go below 0. Applies to every question, in live rooms, homework and solo play.`;
}
// The same explanation as one <span> per sentence, so the interface translation can match each sentence on its own.
const pointsExplainHTML = p =>
  pointsExplain(p)
    .replace(/\.\s+(?=[A-Z])/g, '.\n')
    .split('\n')
    .map(sentence => `<span>${escapeHTML(sentence)}</span>`)
    .join(' ');
const roomGameRules = () => panelToGame(gamePanel || defaultPanel());

function drawGamePanel() {
  const p = gamePanel;
  const set = (id, text) => {
    const el = $(id);
    if (el) el.textContent = text;
  };
  for (const [id, on] of [
    ['#gStreakOn', p.streakOn],
    ['#gBoost', p.boost],
    ['#gShield', p.shield],
    ['#gSpeed', p.speed],
  ]) {
    set(id, on ? 'On' : 'Off');
    $(id)?.setAttribute('aria-pressed', String(on));
  }
  set('#gStep', `+${p.step}`);
  set('#gCap', `${p.cap} in a row`);
  set('#gUses', String(p.uses));
  set('#gMult', `×${p.mult}`);
  set(
    '#gStreakNote',
    `+${p.step} for each correct answer in a row after the first. Tops out at +${p.step * (p.cap - 1)} (${p.cap} in a row). A wrong answer resets it.`
  );
  $$('#roomGame [data-needs]').forEach(row => {
    const off = !(row.dataset.needs === 'streak' ? p.streakOn : p.boost);
    row.dataset.off = String(off);
    row.querySelectorAll('button').forEach(button => {
      button.disabled = off;
    });
  });
  $$('#roomGame [data-g^="after:"]').forEach(button => {
    const on = button.dataset.g === `after:${p.after}`;
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
  });
  const preset = pointsPreset(p.pts);
  $$('#roomGame [data-g^="preset:"]').forEach(button => {
    const on = button.dataset.g === `preset:${preset}`;
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
  });
  $$('#roomGame [data-pt]').forEach(input => {
    if (input.type === 'checkbox') input.checked = p.pts.partial;
    else if (document.activeElement !== input) input.value = String(p.pts[input.dataset.pt]);
  });
  const note = $('#gPointsNote');
  if (note) note.innerHTML = pointsExplainHTML(p.pts);
  set('#gMd', gameLines(panelToGame(p)).trimEnd() || '(no add-on lines: plays as before)');
}

// Shows the quiz file's own settings in the panel; runs when a quiz is opened, not on every keystroke, and only when they changed.
function loadGamePanel() {
  if (!gamePanel) return;
  let game;
  try {
    if (state.mode === 'build' && state.builder) game = state.builder.game || parseGame({});
    else {
      let source = $('#markdownInput').value.replace(/^\uFEFF/, '');
      if (!looksMarkdown(source)) source = plainToMarkdown(source);
      game = parseGame(parseFrontmatter(source).metadata);
    }
  } catch {
    return;
  }
  const key = JSON.stringify(game);
  if (key === state.gameLoaded) return;
  state.gameLoaded = key;
  gamePanel = gameToPanel(game);
  drawGamePanel();
}

// Writes the panel's lines into the quiz (its frontmatter, or the builder) so solo play and homework use them too.
function applyGameToQuiz() {
  const game = roomGameRules();
  if (state.mode === 'build' && state.builder) {
    state.builder.game = game;
    state.dirty = true;
    toast('Added to the quiz.');
    return;
  }
  const box = $('#markdownInput');
  const match = box.value.match(/^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/);
  if (!match) {
    toast('Add the lines to a .md quiz: it starts with a --- block.', 'error');
    return;
  }
  const kept = match[2].split(/\r?\n/).filter(line => !GAME_KEY_LINE.test(line.trim()));
  const added = gameLines(game).trimEnd();
  box.value =
    match[1] + kept.concat(added ? added.split('\n') : []).join('\n') + match[3] + box.value.slice(match[0].length);
  box.dispatchEvent(new Event('input', { bubbles: true }));
  state.dirty = true;
  toast('Added to the quiz file.');
}

function bindGamePanel() {
  const root = $('#roomGame');
  if (!root) return;
  gamePanel = defaultPanel();
  const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
  const actions = {
    streak: p => {
      p.streakOn = !p.streakOn;
    },
    boost: p => {
      p.boost = !p.boost;
    },
    shield: p => {
      p.shield = !p.shield;
    },
    speed: p => {
      p.speed = !p.speed;
    },
    'step-': p => {
      p.step = clamp(p.step - 10, 10, 200);
    },
    'step+': p => {
      p.step = clamp(p.step + 10, 10, 200);
    },
    'cap-': p => {
      p.cap = clamp(p.cap - 1, 2, 10);
    },
    'cap+': p => {
      p.cap = clamp(p.cap + 1, 2, 10);
    },
    'uses-': p => {
      p.uses = clamp(p.uses - 1, 1, 3);
    },
    'uses+': p => {
      p.uses = clamp(p.uses + 1, 1, 3);
    },
    'mult-': p => {
      p.mult = clamp(p.mult - 1, 2, 3);
    },
    'mult+': p => {
      p.mult = clamp(p.mult + 1, 2, 3);
    },
  };
  root.addEventListener('click', event => {
    const button = event.target.closest('[data-g]');
    if (!button || button.disabled) return;
    const key = button.dataset.g;
    if (key.startsWith('after:')) gamePanel.after = key.slice(6);
    else if (key.startsWith('preset:')) gamePanel.pts = { ...POINT_PRESETS[key.slice(7)].pts };
    else actions[key]?.(gamePanel);
    drawGamePanel();
  });
  root.addEventListener('input', event => {
    const input = event.target.closest('[data-pt]');
    if (!input) return;
    if (input.type === 'checkbox') gamePanel.pts.partial = input.checked;
    else if (input.value !== '')
      gamePanel.pts[input.dataset.pt] = clamp(Math.round(Number(input.value) || 0), 0, 10000);
    drawGamePanel();
  });
  root.addEventListener('change', event => {
    if (event.target.closest('[data-pt]')) {
      event.target.blur?.();
      drawGamePanel();
    }
  });
  $('#gApply').addEventListener('click', applyGameToQuiz);
  drawGamePanel();
}

const gameRoomNote = game =>
  game && (game.streak || game.powerups.length)
    ? [
        game.streak ? `streak bonus +${game.streak}` : '',
        ...game.powerups.map(id => POWERUPS.find(item => item.id === id).label.toLowerCase()),
      ]
        .filter(Boolean)
        .join(', ')
    : '';

// Host side: what a player armed is data from the network, so it is cut down to short strings before scoreAnswer sees it.
const cleanArmed = armed => (Array.isArray(armed) ? armed.filter(id => typeof id === 'string').slice(0, 3) : []);
const hostPS = (host, player) => (player.ps ||= newPlayState(host.rules));

// Answer review shown on the results screen when a quiz reveals answers only at the end (frontmatter `reveal_answers: end`).
// `items` rows are {prompt, options, accepted?, correct: [indexes], picked: choice|null, explanation}; live players get the same rows from the host.
function answerReviewListHTML(items) {
  const rows = items
    .map((item, index) => {
      if (item.kind) {
        // Other question types: answers come as ready text. pending = an open answer the teacher has not marked yet.
        const state = item.pending ? 'pending' : item.unscored ? 'saved' : item.ok ? 'ok' : 'bad';
        const label = { pending: 'Waiting for your teacher', saved: 'Saved', ok: 'Correct', bad: 'Wrong' }[state];
        return `<li class="end-review-row ${state === 'ok' ? 'is-ok' : state === 'bad' ? 'is-bad' : ''}">
      <div class="end-review-top"><span class="end-review-num">${index + 1}</span><strong class="end-review-q">${richText(item.prompt)}</strong><span class="end-review-mark">${state === 'ok' || state === 'bad' ? ico(state === 'ok' ? 'check' : 'x', 'ico-s') : ''} ${label}</span></div>
      <div class="end-review-line">Your answer: <strong>${richText(item.mine || 'No answer')}</strong></div>
      ${item.right && state !== 'ok' ? `<div class="end-review-line">${item.unscored || item.pending ? 'A good answer' : 'Correct answer'}: <strong>${richText(item.right)}</strong></div>` : ''}
      ${item.explanation ? `<div class="end-review-line end-review-why">${richText(item.explanation)}</div>` : ''}
    </li>`;
      }
      const text = Array.isArray(item.accepted);
      const right = text
        ? item.accepted.join(' / ')
        : (item.correct || [])
            .map(at => item.options?.[at])
            .filter(value => value != null)
            .join(', ');
      const picked =
        item.picked == null || item.picked === ''
          ? ''
          : text
            ? String(item.picked)
            : []
                .concat(item.picked ?? [])
                .map(at => item.options?.[at])
                .filter(value => value != null)
                .join(', ');
      const ok =
        item.ok ?? (text ? false : JSON.stringify([].concat(item.picked ?? [])) === JSON.stringify(item.correct || []));
      return `<li class="end-review-row ${ok ? 'is-ok' : 'is-bad'}">
      <div class="end-review-top"><span class="end-review-num">${index + 1}</span><strong class="end-review-q">${richText(item.prompt)}</strong><span class="end-review-mark">${ico(ok ? 'check' : 'x', 'ico-s')} ${ok ? 'Correct' : 'Wrong'}</span></div>
      <div class="end-review-line">Your answer: <strong>${picked ? escapeHTML(picked) : 'No answer'}</strong></div>
      ${ok ? '' : `<div class="end-review-line">Correct answer: <strong>${escapeHTML(right)}</strong></div>`}
      ${item.explanation ? `<div class="end-review-line end-review-why">${richText(item.explanation)}</div>` : ''}
    </li>`;
    })
    .join('');
  return `<section class="end-review" aria-label="Your answers"><h3>Your answers</h3><ol>${rows}</ol></section>`;
}
