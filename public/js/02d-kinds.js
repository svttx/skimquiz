/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* ---------- Question types beyond multiple choice and typed answers ----------
   Written in the quiz file with a `> Type:` line under the question heading:

   ## Put the planets in order from the Sun        ## Match the capitals          ## Sort the animals
   > Type: order                                   > Type: match                   > Type: groups
   - Mercury   (listed in the right order)         - France = Paris                > Groups: Mammals | Reptiles
   - Venus                                         - Japan = Tokyo                 - Dog = Mammals
   - Earth                                         - Kenya = Nairobi               - Snake = Reptiles

   ## Water boils at ___ °C at sea level, ___ °F   ## How was today's lesson?     ## Explain photosynthesis
   > Type: blanks                                  > Type: poll                    > Type: open
   = 100                                           - [ ] Easy                      = Plants turn light into sugar   (model answer, optional)
   = 212                                           - [ ] Just right
                                                                                   ## One word for this unit
   ## Tap the heart                                                                > Type: cloud
   > Type: hotspot
   ![Diagram](img:...)
   = 42, 55, 8      (x %, y %, radius %; several lines = several right places)

   Number answers need no type: a typed answer written `= 9.8 ± 0.1`, `= 9.8 +- 0.1` or `= 9.7..9.9` accepts any number in the range.
   Poll, open and cloud questions have no right answer: they give no points and do not count in "% right" (open answers in graded
   homework are marked by the teacher).

   A question as played (qkPrepare) is a copy in screen order: shuffled items carry `perm` (screen position -> position in the file)
   and `key` (the right answer in screen positions). A player's answer ("choice") is always in screen positions; qkPublic is what a
   phone receives in a live game, with no answers in it. */
const QK_KINDS = ['poll', 'order', 'match', 'groups', 'blanks', 'open', 'cloud', 'hotspot'];
const QK_UNSCORED = ['poll', 'open', 'cloud'];
const QK_LABEL = {
  choice: 'Multiple choice',
  text: 'Type the answer',
  number: 'Number',
  truefalse: 'True or false',
  poll: 'Poll (no right answer)',
  order: 'Put in order',
  match: 'Match pairs',
  groups: 'Sort into groups',
  blanks: 'Fill in the blanks',
  open: 'Open answer',
  cloud: 'Word cloud',
  hotspot: 'Tap on the picture',
};
const QK_HIDDEN = 'answer-kept-by-server'; // placeholder in the student copy of graded homework
const BLANK_RE = /_{3,}/g;
const isSpecial = q => QK_KINDS.includes(q?.kind);
const isScored = q => !QK_UNSCORED.includes(q?.kind);
const qkBlankCount = prompt => (String(prompt || '').match(BLANK_RE) || []).length;

/* ---------- Numbers ---------- */
const QK_NUM = '[-−]?\\d+(?:[.,]\\d+)?';
const qkToNumber = text => Number(String(text).replace('−', '-').replace(',', '.'));
function qkNumberRange(text) {
  const t = String(text ?? '').trim();
  let m = t.match(new RegExp(`^(${QK_NUM})\\s*(?:±|\\+-|\\+/-)\\s*(\\d+(?:[.,]\\d+)?)$`));
  if (m) {
    const v = qkToNumber(m[1]);
    const d = Math.abs(qkToNumber(m[2]));
    return [v - d, v + d];
  }
  m = t.match(new RegExp(`^(${QK_NUM})\\s*\\.\\.\\s*(${QK_NUM})$`));
  if (m) {
    const a = qkToNumber(m[1]);
    const b = qkToNumber(m[2]);
    return [Math.min(a, b), Math.max(a, b)];
  }
  return null;
}
// The number a student typed: "9,81", "9.81 m/s²", "−3" (units after the number are fine; other digits are not).
function qkTypedNumber(text) {
  const m = String(text ?? '')
    .trim()
    .match(new RegExp(`^(${QK_NUM})\\s*([^\\d]*)$`));
  return m ? qkToNumber(m[1]) : null;
}
// Typed answers (typed questions and blanks): exact text (normText rules) or a number inside a written range.
function typedMatches(accepted, typed) {
  const norm = normText(typed);
  if (!norm) return false;
  if ((accepted || []).some(answer => !qkNumberRange(answer) && normText(answer) === norm)) return true;
  const n = qkTypedNumber(typed);
  if (n == null || !Number.isFinite(n)) return false;
  return (accepted || []).some(answer => {
    const r = qkNumberRange(answer);
    return r && n >= r[0] - 1e-9 && n <= r[1] + 1e-9;
  });
}
const qkRangeText = answer => {
  const r = qkNumberRange(answer);
  return r ? `${+r[0].toFixed(6)}–${+r[1].toFixed(6)}` : answer;
};

/* ---------- Reading a question from the file (called by parseMarkdownQuiz) ----------
   parts: { prompt, items: ["text" from "- ..." lines], eqs: ["text" from "= ..." lines], groupsLine, image, hidden: student copy } */
function qkSplitPair(text, n, what) {
  const at = text.indexOf('=');
  if (at < 0) throw new Error(`Question ${n}: write each ${what} as "left = right".`);
  const left = cleanText(text.slice(0, at)).slice(0, 200);
  const right = cleanText(text.slice(at + 1)).slice(0, 200);
  if (!left || !right) throw new Error(`Question ${n}: a ${what} has an empty side.`);
  return [left, right];
}
function qkBuild(kind, parts, n) {
  const base = {
    kind,
    prompt: parts.prompt,
    options: [],
    accepted: [],
    correctIndex: -1,
    correctIndexes: [],
    multi: false,
  };
  const items = parts.items.map(text => cleanText(text).slice(0, 200)).filter(Boolean);
  const count = (lo, hi, what) => {
    if (items.length < lo || items.length > hi)
      throw new Error(`Question ${n} (${QK_LABEL[kind]}) needs ${lo}–${hi} ${what}.`);
  };
  if (kind === 'poll') {
    count(2, MAX_OPTIONS, 'options');
    return { ...base, options: items };
  }
  if (kind === 'order') {
    count(2, MAX_OPTIONS, 'items, listed in the right order');
    if (new Set(items.map(t => t.toLowerCase())).size !== items.length)
      throw new Error(`Question ${n}: two items read the same, so their order cannot be checked.`);
    return { ...base, options: items };
  }
  if (kind === 'match') {
    count(2, MAX_OPTIONS, 'pairs ("left = right")');
    const pairs = items.map(text => qkSplitPair(text, n, 'pair'));
    if (new Set(pairs.map(p => p[1].toLowerCase())).size !== pairs.length)
      throw new Error(`Question ${n}: two right-hand answers read the same.`);
    return { ...base, lefts: pairs.map(p => p[0]), rights: pairs.map(p => p[1]) };
  }
  if (kind === 'groups') {
    count(2, 30, 'items ("item = group")');
    const pairs = items.map(text =>
      parts.hidden && !text.includes('=') ? [cleanText(text), '?'] : qkSplitPair(text, n, 'item')
    );
    let groups = String(parts.groupsLine || '')
      .split('|')
      .map(g => cleanText(g).slice(0, 60))
      .filter(Boolean);
    if (!groups.length)
      pairs.forEach(p => {
        if (p[1] !== '?' && !groups.some(g => g.toLowerCase() === p[1].toLowerCase())) groups.push(p[1]);
      });
    groups = groups.slice(0, 8);
    if (groups.length < 2) throw new Error(`Question ${n}: sort into at least 2 groups.`);
    const groupOf = pairs.map(p => (p[1] === '?' ? -1 : groups.findIndex(g => g.toLowerCase() === p[1].toLowerCase())));
    if (!parts.hidden && groupOf.some(g => g < 0))
      throw new Error(`Question ${n}: every item needs one of the groups: ${groups.join(', ')}.`);
    return { ...base, options: pairs.map(p => p[0].slice(0, 200)), groups, groupOf };
  }
  if (kind === 'blanks') {
    const blanks = qkBlankCount(parts.prompt);
    if (blanks < 1 || blanks > 6)
      throw new Error(`Question ${n}: write 1–6 blanks in the question as ___ (three underscores).`);
    if (parts.eqs.length !== blanks)
      throw new Error(
        `Question ${n}: it has ${blanks} blank${blanks === 1 ? '' : 's'}, so it needs ${blanks} "= answer" line${blanks === 1 ? '' : 's'}.`
      );
    const answers = parts.eqs.map(line =>
      line
        .split('|')
        .map(t => cleanText(t).slice(0, 160))
        .filter(Boolean)
        .slice(0, MAX_ACCEPTED)
    );
    if (answers.some(a => !a.length)) throw new Error(`Question ${n}: a blank has no answer.`);
    return { ...base, blanks: answers };
  }
  if (kind === 'open')
    return {
      ...base,
      accepted: parts.eqs
        .slice(0, 1)
        .map(t => cleanText(t).slice(0, 1000))
        .filter(Boolean),
    };
  if (kind === 'cloud') return base;
  if (kind === 'hotspot') {
    if (!parts.image) throw new Error(`Question ${n} (tap on the picture) needs a picture.`);
    const spots = parts.hidden
      ? []
      : parts.eqs
          .map(line =>
            line
              .split(/[\s,;]+/)
              .filter(Boolean)
              .map(Number)
          )
          .filter(v => v.length >= 2 && v.every(Number.isFinite))
          .map(([x, y, r]) => [
            Math.max(0, Math.min(100, x)),
            Math.max(0, Math.min(100, y)),
            Math.max(2, Math.min(50, r || 8)),
          ])
          .slice(0, 5);
    if (!parts.hidden && !spots.length)
      throw new Error(`Question ${n}: mark the right place with "= x, y, radius" (percent of the picture).`);
    return { ...base, spots };
  }
  throw new Error(`Question ${n}: unknown type "${kind}".`);
}
const qkKindName = value => {
  const k = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
  const map = {
    poll: 'poll',
    survey: 'poll',
    order: 'order',
    sequence: 'order',
    reorder: 'order',
    match: 'match',
    matching: 'match',
    pairs: 'match',
    groups: 'groups',
    group: 'groups',
    sort: 'groups',
    categorize: 'groups',
    categorise: 'groups',
    blanks: 'blanks',
    blank: 'blanks',
    fillintheblanks: 'blanks',
    fillintheblank: 'blanks',
    open: 'open',
    openended: 'open',
    essay: 'open',
    cloud: 'cloud',
    wordcloud: 'cloud',
    hotspot: 'hotspot',
    tap: 'hotspot',
    taponthepicture: 'hotspot',
  };
  return map[k] || '';
};

/* ---------- Writing a question back to the file ---------- */
function qkLines(q) {
  const out = [`> Type: ${q.kind}`];
  if (q.kind === 'poll') q.options.forEach(o => out.push(`- [ ] ${o}`));
  else if (q.kind === 'order') q.options.forEach(o => out.push(`- ${o}`));
  else if (q.kind === 'match') q.lefts.forEach((l, i) => out.push(`- ${l} = ${q.rights[i]}`));
  else if (q.kind === 'groups') {
    out.push(`> Groups: ${q.groups.join(' | ')}`);
    q.options.forEach((o, i) => out.push(`- ${o} = ${q.groupOf[i] >= 0 ? q.groups[q.groupOf[i]] : '?'}`));
  } else if (q.kind === 'blanks') q.blanks.forEach(a => out.push(`= ${a.join(' | ')}`));
  else if (q.kind === 'open') (q.accepted || []).forEach(a => out.push(`= ${a}`));
  else if (q.kind === 'hotspot') (q.spots || []).forEach(s => out.push(`= ${s.map(v => +v.toFixed(1)).join(', ')}`));
  return out;
}

/* ---------- The copy that is played (screen order) ---------- */
function qkShuffle(n, perm) {
  if (
    Array.isArray(perm) &&
    perm.length === n &&
    new Set(perm).size === n &&
    perm.every(v => Number.isInteger(v) && v >= 0 && v < n)
  )
    return [...perm];
  const list = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i -= 1) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
    [list[i], list[j]] = [list[j], list[i]];
  }
  if (n > 1 && list.every((v, i) => v === i)) list.push(list.shift()); // never already solved
  return list;
}
function qkPrepare(q, shuffleOptions, perm) {
  const copy = {
    ...q,
    kind: q.kind,
    options: [...(q.options || [])],
    correctIndex: -1,
    correctIndexes: [],
    multi: false,
  };
  if (q.kind === 'poll') {
    copy.perm = shuffleOptions ? qkShuffle(q.options.length, perm) : q.options.map((_, i) => i);
    copy.options = copy.perm.map(i => q.options[i]);
  } else if (q.kind === 'order') {
    copy.perm = qkShuffle(q.options.length, perm);
    copy.options = copy.perm.map(i => q.options[i]);
    copy.key = q.options.map((_, k) => copy.perm.indexOf(k));
  } else if (q.kind === 'match') {
    copy.perm = qkShuffle(q.rights.length, perm);
    copy.rights = copy.perm.map(i => q.rights[i]);
    copy.key = q.lefts.map((_, i) => copy.perm.indexOf(i));
  } else if (q.kind === 'groups') {
    copy.perm = qkShuffle(q.options.length, perm);
    copy.options = copy.perm.map(i => q.options[i]);
    copy.key = copy.perm.map(i => q.groupOf[i]);
  }
  copy.src = q;
  return copy;
}
// What a phone receives in a live game: enough to show the question, never the answer.
function qkPublic(q) {
  const out = { kind: q.kind };
  if (q.kind === 'poll' || q.kind === 'order' || q.kind === 'groups') out.options = q.options;
  if (q.kind === 'match') {
    out.lefts = q.lefts;
    out.rights = q.rights;
  }
  if (q.kind === 'groups') out.groups = q.groups;
  if (q.kind === 'blanks') out.blanks = q.blanks.length;
  return out;
}

/* ---------- Answers ---------- */
const qkInts = (value, n, lo, hi) =>
  Array.isArray(value) && value.length === n && value.every(v => Number.isInteger(v) && v >= lo && v < hi)
    ? [...value]
    : null;
function qkClean(q, choice) {
  const text = max => (typeof choice === 'string' ? choice.replace(/\s+/g, ' ').trim().slice(0, max) || null : null);
  if (q.kind === 'poll') return Number.isInteger(choice) && choice >= 0 && choice < q.options.length ? choice : null;
  if (q.kind === 'order') {
    const list = qkInts(choice, q.options.length, 0, q.options.length);
    return list && new Set(list).size === list.length ? list : null;
  }
  if (q.kind === 'match') return qkInts(choice, q.lefts.length, 0, q.rights.length);
  if (q.kind === 'groups') return qkInts(choice, q.options.length, 0, q.groups.length);
  if (q.kind === 'blanks') {
    const count = Array.isArray(q.blanks) ? q.blanks.length : Number(q.blanks) || 0;
    if (!Array.isArray(choice) || choice.length !== count) return null;
    const list = choice.map(v => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 160) : ''));
    return list.some(Boolean) ? list : null;
  }
  if (q.kind === 'open') return text(1000);
  if (q.kind === 'cloud') return text(40);
  if (q.kind === 'hotspot')
    return Array.isArray(choice) && choice.length === 2 && choice.every(v => Number.isFinite(v) && v >= 0 && v <= 100)
      ? choice.map(v => Math.round(v * 10) / 10)
      : null;
  return null;
}
function qkOk(q, choice) {
  const clean = qkClean(q, choice);
  if (clean === null || !isScored(q)) return false;
  if (q.kind === 'order' || q.kind === 'match' || q.kind === 'groups')
    return Array.isArray(q.key) && clean.every((v, i) => v === q.key[i]);
  if (q.kind === 'blanks') return clean.every((typed, i) => typedMatches(q.blanks[i], typed));
  if (q.kind === 'hotspot') return (q.spots || []).some(([x, y, r]) => Math.hypot(clean[0] - x, clean[1] - y) <= r);
  return false;
}
// Fraction right, for "partly right" points (order: items in the right place; match/groups/blanks: right parts).
function qkPart(q, choice) {
  const clean = qkClean(q, choice);
  if (clean === null || !isScored(q) || qkOk(q, choice)) return 0;
  if (Array.isArray(q.key) && (q.kind === 'order' || q.kind === 'match' || q.kind === 'groups'))
    return clean.filter((v, i) => v === q.key[i]).length / q.key.length;
  if (q.kind === 'blanks') return clean.filter((typed, i) => typedMatches(q.blanks[i], typed)).length / q.blanks.length;
  return 0;
}
function qkAnswerText(q) {
  const s = q.src || q;
  if (q.kind === 'order') return s.options.join(' → ');
  if (q.kind === 'match') return s.lefts.map((l, i) => `${l} → ${s.rights[i]}`).join('; ');
  if (q.kind === 'groups')
    return s.groups.map((g, gi) => `${g}: ${s.options.filter((_, i) => s.groupOf[i] === gi).join(', ')}`).join('; ');
  if (q.kind === 'blanks') return s.blanks.map(a => qkRangeText(a[0])).join(' · ');
  if (q.kind === 'open') return (s.accepted || [])[0] || '';
  if (q.kind === 'hotspot') return 'the marked place on the picture';
  return '';
}
function qkChoiceText(q, choice) {
  const c = qkClean(q, choice);
  if (c === null) return 'No answer';
  if (q.kind === 'poll') return q.options[c];
  if (q.kind === 'order') return c.map(i => q.options[i]).join(' → ');
  if (q.kind === 'match') return q.lefts.map((l, i) => `${l} → ${q.rights[c[i]]}`).join('; ');
  if (q.kind === 'groups') return q.options.map((item, i) => `${item}: ${q.groups[c[i]]}`).join('; ');
  if (q.kind === 'blanks') return c.map(t => t || '…').join(' · ');
  if (q.kind === 'hotspot') return `tapped at ${Math.round(c[0])}%, ${Math.round(c[1])}%`;
  return String(c);
}

/* ---------- Answer box (solo, homework and live games) ----------
   qkInputHTML(q, tag) draws it; qkMount(root, q, onChange) wires it and calls onChange(choice or null); qkLock(root, q, choice)
   shows right and wrong parts after answering (pass q with a key; live phones get no key and only lock). */
function qkInputHTML(q, tag) {
  const k = q.kind;
  if (k === 'poll')
    return `<div class="play-options${q.options.length > 6 ? ' dense' : ''}">${q.options.map((o, i) => `<button class="play-option" type="button" data-qk-pick="${i}"><span class="option-letter">${String.fromCharCode(65 + i)}</span><span>${richText(o)}</span></button>`).join('')}</div>`;
  if (k === 'order')
    return `<p class="multi-hint">Put them in order: first at the top. Use the arrows.</p><ol class="qk-order" data-qk-order>${q.options.map((o, i) => `<li data-i="${i}"><span class="qk-order-text">${richText(o)}</span><span class="qk-order-tools"><button type="button" class="icon-button" data-qk-up aria-label="Move up">${typeof ico === 'function' ? ico('up') : '↑'}</button><button type="button" class="icon-button" data-qk-down aria-label="Move down">${typeof ico === 'function' ? ico('down') : '↓'}</button></span></li>`).join('')}</ol>`;
  if (k === 'match')
    return `<div class="qk-match">${q.lefts.map((l, i) => `<label class="qk-match-row"><span>${richText(l)}</span><select data-qk-match="${i}"><option value="">Choose…</option>${q.rights.map((r, j) => `<option value="${j}">${escapeHTML(r)}</option>`).join('')}</select></label>`).join('')}</div>`;
  if (k === 'groups')
    return `<div class="qk-groups">${q.options.map((item, i) => `<div class="qk-group-row"><span class="qk-group-item">${richText(item)}</span><span class="qk-group-pick" role="radiogroup" aria-label="Group for ${escapeHTML(item)}">${q.groups.map((g, j) => `<button type="button" class="qk-chip" role="radio" aria-checked="false" data-qk-group="${i}:${j}">${escapeHTML(g)}</button>`).join('')}</span></div>`).join('')}</div>`;
  if (k === 'blanks') {
    const n = Array.isArray(q.blanks) ? q.blanks.length : Number(q.blanks) || 0;
    return `<div class="qk-blanks">${Array.from({ length: n }, (_, i) => `<label class="qk-blank"><span>Blank ${i + 1}</span><input data-qk-blank="${i}" maxlength="160" autocomplete="off" autocapitalize="off" spellcheck="false" id="${tag}Blank${i}"></label>`).join('')}</div>`;
  }
  if (k === 'open')
    return `<textarea class="qk-open" data-qk-text maxlength="1000" rows="4" placeholder="Write your answer" aria-label="Your answer"></textarea>`;
  if (k === 'cloud')
    return `<input class="typed-input" data-qk-text maxlength="40" placeholder="One word or a short phrase" aria-label="Your word" autocomplete="off">`;
  if (k === 'hotspot') return '<p class="multi-hint" data-qk-hot-hint>Tap the right place on the picture.</p>';
  return '';
}
function qkMount(root, q, onChange, locked = () => false) {
  const k = q.kind;
  if (k === 'poll') {
    $$('[data-qk-pick]', root).forEach(b =>
      b.addEventListener('click', () => {
        if (locked()) return;
        $$('[data-qk-pick]', root).forEach(x => x.classList.toggle('selected', x === b));
        onChange(Number(b.dataset.qkPick));
      })
    );
  } else if (k === 'order') {
    const list = $('[data-qk-order]', root);
    const read = () => onChange([...list.children].map(li => Number(li.dataset.i)));
    list.addEventListener('click', event => {
      if (locked()) return;
      const li = event.target.closest('li');
      if (!li) return;
      if (event.target.closest('[data-qk-up]') && li.previousElementSibling)
        list.insertBefore(li, li.previousElementSibling);
      else if (event.target.closest('[data-qk-down]') && li.nextElementSibling)
        list.insertBefore(li.nextElementSibling, li);
      else return;
      li.querySelector(event.target.closest('[data-qk-up]') ? '[data-qk-up]' : '[data-qk-down]')?.focus();
      read();
    });
    read(); // the shown order is an answer too
  } else if (k === 'match') {
    const read = () => {
      const v = $$('[data-qk-match]', root).map(s => (s.value === '' ? -1 : Number(s.value)));
      onChange(v.every(x => x >= 0) ? v : null);
    };
    $$('[data-qk-match]', root).forEach(s =>
      s.addEventListener('change', () => {
        if (!locked()) read();
      })
    );
  } else if (k === 'groups') {
    const picks = q.options.map(() => -1);
    $$('[data-qk-group]', root).forEach(b =>
      b.addEventListener('click', () => {
        if (locked()) return;
        const [i, j] = b.dataset.qkGroup.split(':').map(Number);
        picks[i] = j;
        $$(`[data-qk-group^="${i}:"]`, root).forEach(x => {
          const on = x === b;
          x.classList.toggle('selected', on);
          x.setAttribute('aria-checked', String(on));
        });
        onChange(picks.every(v => v >= 0) ? [...picks] : null);
      })
    );
  } else if (k === 'blanks') {
    const read = () => {
      const v = $$('[data-qk-blank]', root).map(x => x.value);
      onChange(v.some(x => x.trim()) ? v : null);
    };
    $$('[data-qk-blank]', root).forEach(x =>
      x.addEventListener('input', () => {
        if (!locked()) read();
      })
    );
    $('[data-qk-blank]', root)?.focus({ preventScroll: true });
  } else if (k === 'open' || k === 'cloud') {
    const box = $('[data-qk-text]', root);
    box?.addEventListener('input', () => {
      if (!locked()) onChange(box.value.trim() ? box.value : null);
    });
    box?.focus({ preventScroll: true });
  } else if (k === 'hotspot') {
    const host = $('.question-media, .media-figure, figure', root) || $('img', root)?.parentElement;
    const wire = () => {
      const img = $('img', root);
      if (!img || img.dataset.qkWired) return;
      img.dataset.qkWired = '1';
      const box = img.parentElement;
      box.classList.add('qk-hot');
      img.addEventListener('click', event => {
        if (locked()) return;
        const r = img.getBoundingClientRect();
        const x = Math.max(0, Math.min(100, ((event.clientX - r.left) / r.width) * 100));
        const y = Math.max(0, Math.min(100, ((event.clientY - r.top) / r.height) * 100));
        $('.qk-dot', box)?.remove();
        box.insertAdjacentHTML(
          'beforeend',
          `<span class="qk-dot" style="left:${(img.offsetLeft + (x / 100) * img.offsetWidth).toFixed(1)}px;top:${(img.offsetTop + (y / 100) * img.offsetHeight).toFixed(1)}px"></span>`
        );
        onChange([x, y]);
      });
    };
    wire();
    if (host) new MutationObserver(wire).observe(root, { childList: true, subtree: true });
  }
}
function qkLock(root, q, choice) {
  $$(
    'button[data-qk-pick], [data-qk-up], [data-qk-down], [data-qk-group], select[data-qk-match], input[data-qk-blank], [data-qk-text]',
    root
  ).forEach(el => {
    el.disabled = true;
  });
  if (!q.key && q.kind !== 'blanks' && q.kind !== 'hotspot') return;
  const c = qkClean(q, choice);
  if (q.kind === 'order' && c)
    $$('[data-qk-order] li', root).forEach((li, pos) => li.classList.add(c[pos] === q.key[pos] ? 'ok' : 'bad'));
  if (q.kind === 'match')
    $$('[data-qk-match]', root).forEach((s, i) =>
      s.closest('.qk-match-row')?.classList.add(c && c[i] === q.key[i] ? 'ok' : 'bad')
    );
  if (q.kind === 'groups')
    $$('.qk-group-row', root).forEach((row, i) => row.classList.add(c && c[i] === q.key[i] ? 'ok' : 'bad'));
  if (q.kind === 'blanks' && Array.isArray(q.blanks))
    $$('[data-qk-blank]', root).forEach((input, i) =>
      input.classList.add(c && typedMatches(q.blanks[i], c[i]) ? 'ok' : 'bad')
    );
  if (q.kind === 'hotspot' && Array.isArray(q.spots)) {
    const img = $('img', root);
    if (img)
      q.spots.forEach(([x, y, r]) =>
        img.parentElement.insertAdjacentHTML(
          'beforeend',
          `<span class="qk-spot" style="left:${(img.offsetLeft + (x / 100) * img.offsetWidth).toFixed(1)}px;top:${(img.offsetTop + (y / 100) * img.offsetHeight).toFixed(1)}px;width:${((2 * r) / 100) * img.offsetWidth}px;height:${((2 * r) / 100) * img.offsetWidth}px"></span>`
        )
      );
  }
}

/* ---------- Paper test (js/14-print.js) ---------- */
function qkPrintHTML(q) {
  const L = 'ABCDEFGHIJKL';
  if (q.kind === 'poll')
    return `<ol class="pt-options">${q.options.map((o, i) => `<li><span class="pt-box">${L[i]}</span>${richText(o)}</li>`).join('')}</ol>`;
  if (q.kind === 'order')
    return `<p class="pt-note">Number them 1–${q.options.length} in the right order.</p><ol class="pt-options pt-plain">${q.options.map(o => `<li><span class="pt-box pt-square"></span>${richText(o)}</li>`).join('')}</ol>`;
  if (q.kind === 'match')
    return `<div class="pt-match"><ol>${q.lefts.map(l => `<li>${richText(l)} <span class="pt-blank-box"></span></li>`).join('')}</ol><ol type="A">${q.rights.map(r => `<li>${richText(r)}</li>`).join('')}</ol></div><p class="pt-note">Write the letter of the matching answer.</p>`;
  if (q.kind === 'groups')
    return `<table class="pt-groups"><tr><th></th>${q.groups.map(g => `<th>${escapeHTML(g)}</th>`).join('')}</tr>${q.options.map(item => `<tr><td>${richText(item)}</td>${q.groups.map(() => '<td><span class="pt-box pt-square"></span></td>').join('')}</tr>`).join('')}</table>`;
  if (q.kind === 'blanks')
    return `<div class="pt-line">${Array.from({ length: q.blanks.length }, (_, i) => `${i + 1}.<i></i>`).join(' ')}</div>`;
  if (q.kind === 'open') return '<div class="pt-lines"><i></i><i></i><i></i><i></i></div>';
  if (q.kind === 'cloud') return '<div class="pt-line">Answer:<i></i></div>';
  if (q.kind === 'hotspot') return '<p class="pt-note">Circle the right place on the picture.</p>';
  return '';
}
// Print answer key in the order shown on that paper.
function qkPrintAnswer(q) {
  const L = 'ABCDEFGHIJKL';
  if (q.kind === 'order' && q.key) return `${q.options.map((_, d) => q.key.indexOf(d) + 1).join(', ')} (top to bottom)`;
  if (q.kind === 'match' && q.key) return q.key.map((d, i) => `${i + 1}${L[d]}`).join(', ');
  return qkAnswerText(q) || '—';
}

/* ---------- Teacher screen in a live game: a word cloud, or the list of open answers (no names) ---------- */
function qkTextsHTML(q, texts) {
  if (!texts.length) return '<p class="muted">No answers.</p>';
  if (q.kind === 'open')
    return `<ul class="qk-open-list" aria-label="Answers">${shuffleCopy(texts)
      .map(t => `<li>${escapeHTML(t)}</li>`)
      .join('')}</ul>`;
  const counts = new Map();
  for (const t of texts) {
    const key = normText(t);
    if (!key) continue;
    const item = counts.get(key) || { text: t.trim(), n: 0 };
    item.n += 1;
    counts.set(key, item);
  }
  const list = [...counts.values()].sort((a, b) => b.n - a.n).slice(0, 60);
  const max = list[0]?.n || 1;
  return `<div class="qk-cloud" aria-label="Word cloud">${list.map(w => `<span style="font-size:${(14 + 30 * (w.n / max)).toFixed(0)}px" title="${w.n}">${escapeHTML(w.text)}</span>`).join('')}</div>`;
}
const shuffleCopy = list => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};
