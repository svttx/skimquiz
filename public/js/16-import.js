/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
/* Bringing a quiz in from Quizlet or Google Forms by pasting text (nothing is sent anywhere).
   Quizlet: a set's Export text (term, Tab, definition, one card per line) becomes flashcards, a multiple-choice quiz made from the
   other cards' definitions, or a type-the-term quiz.
   Google Forms: the text copied from a form's page becomes questions in the maker. Forms hides its answer key from the people
   filling it in, so the teacher ticks the right answers; a short script (shown in the dialog) exports the form WITH its answers
   as a spreadsheet that the normal Excel import reads. */

/* ---------- Quizlet ---------- */
// Finds how terms and definitions are separated (Tab, " - ", comma or semicolon) and how cards are separated (new line or ";").
function parseQuizlet(text) {
  const source = String(text || '')
    .replace(/\r\n?/g, '\n')
    .trim();
  if (!source) return [];
  let rows = source
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  if (rows.length === 1 && (rows[0].match(/;/g) || []).length >= 2)
    rows = rows[0]
      .split(';')
      .map(r => r.trim())
      .filter(Boolean); // "row separator: ;"
  const share = re => rows.filter(row => re.test(row)).length / rows.length;
  const sep =
    share(/\t/) >= 0.6
      ? '\t'
      : share(/ [-–—] /) >= 0.6
        ? / [-–—] /
        : share(/,/) >= 0.8
          ? ','
          : share(/;/) >= 0.8
            ? ';'
            : share(/:/) >= 0.8
              ? ':'
              : null;
  if (!sep) return [];
  const cards = [];
  for (const row of rows) {
    const at = typeof sep === 'string' ? row.indexOf(sep) : row.search(sep);
    if (at <= 0) continue;
    const width = typeof sep === 'string' ? sep.length : row.match(sep)[0].length;
    const term = row.slice(0, at).trim().slice(0, 200);
    const definition = row
      .slice(at + width)
      .trim()
      .slice(0, 300);
    if (term && definition) cards.push({ term, definition });
  }
  return cards.slice(0, 200);
}

const mdLine = text =>
  String(text)
    .replace(/\s+/g, ' ')
    .replace(/^([#>=\-*]|\d+\.)\s*/, '')
    .trim();
function quizletToMarkdown(cards, mode, title) {
  const head = type =>
    `---\n${type ? `type: ${type}\n` : ''}title: ${mdLine(title) || 'Imported set'}\n${type ? '' : 'seconds_per_question: 30\nshuffle_questions: true\nshuffle_options: true\n'}---\n`;
  if (mode === 'flashcards')
    return head('flashcards') + cards.map(c => `\n## ${mdLine(c.term)}\n${mdLine(c.definition)}\n`).join('');
  if (mode === 'typed')
    return (
      head('') + cards.map(c => `\n## ${mdLine(c.definition)}\n= ${mdLine(c.term).replace(/\|/g, '/')}\n`).join('')
    );
  // Multiple choice: the term is the question, its definition plus up to 3 others are the options (all different).
  return (
    head('') +
    cards
      .map((c, i) => {
        const others = [
          ...new Set(
            cards
              .filter((o, j) => j !== i && o.definition.toLowerCase() !== c.definition.toLowerCase())
              .map(o => o.definition)
          ),
        ];
        const picks = shuffleCopy(others).slice(0, 3);
        return `\n## ${mdLine(c.term)}\n${[c.definition, ...picks].map((d, k) => `- [${k === 0 ? 'x' : ' '}] ${mdLine(d)}`).join('\n')}\n`;
      })
      .join('')
  );
}

/* ---------- Google Forms (copied page text) ---------- */
const FORM_JUNK = [
  /^\*?\s*(indicates required question|required|обязательный вопрос|міндетті сұрақ)\.?$/i,
  /^(submit|clear form|next|back|send|отправить|очистить форму|далее|назад|жіберу|форманы тазалау|келесі|артқа)$/i,
  /^(your answer|other:?|мой ответ|другое:?|менің жауабым|басқа:?|choose|выбрать|таңдау)$/i,
  /^never submit passwords/i,
  /^this (content|form) (is neither|was created)/i,
  /^(report abuse|terms of service|privacy policy|google forms|google формы|google пішіндері)\b/i,
  /^(sign in to google|switch account|not shared|войдите в аккаунт|сменить аккаунт|не открыт для доступа)/i,
  /^page \d+ of \d+$/i,
  /^страница \d+ из \d+$/i,
  /^никогда не отправляйте пароли/i,
  /^содержание не является/i,
  /^(email|адрес электронной почты|электрондық пошта)\s*\*?$/i,
  /^(record|записать|жазу) .* (email|адрес)/i,
];
const FORM_POINTS = /^\d+\s*(points?|баллов|балла|балл|ұпай)$/i;
function parseGoogleFormText(text) {
  const lines = String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(l => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  // A line followed by the "Your answer" box is a short-answer question, whatever it ends with.
  const asks = new Set(
    lines
      .map((line, i) => (/^(your answer|мой ответ|менің жауабым)$/i.test(lines[i + 1] || '') ? line : null))
      .filter(Boolean)
  );
  const keep = lines.filter(line => !FORM_JUNK.some(re => re.test(line)));
  // A question is a line followed by a points line, or a line ending in "*" (required) or "?".
  const isQuestionAt = i =>
    FORM_POINTS.test(keep[i + 1] || '') || /\s\*$/.test(keep[i]) || /\?\s*\*?$/.test(keep[i]) || asks.has(keep[i]);
  let first = keep.findIndex((_, i) => !FORM_POINTS.test(keep[i]) && isQuestionAt(i));
  if (first < 0) return { title: keep[0] || '', questions: [] };
  const title = first > 0 ? keep[0] : '';
  const questions = [];
  let current = null;
  for (let i = first; i < keep.length; i += 1) {
    const line = keep[i];
    if (FORM_POINTS.test(line)) continue;
    if (isQuestionAt(i) || !current) {
      current = { prompt: line.replace(/\s\*$/, '').slice(0, 300), options: [] };
      questions.push(current);
      continue;
    }
    if (current.options.length < 12 && line.length <= 200) current.options.push(line);
  }
  // Questions with one or no option lines were short-answer questions ("Your answer" was removed above).
  return {
    title,
    questions: questions
      .slice(0, 200)
      .map(q => ({ ...q, options: [...new Set(q.options)], typed: q.options.length < 2 })),
  };
}

// Apps Script that exports a Google Form WITH its answer key as a spreadsheet in the SkimQuiz Excel layout.
const FORMS_SCRIPT = `function exportForSkimQuiz() {
  var form = FormApp.getActiveForm();
  var rows = [], widest = 2;
  form.getItems().forEach(function (item) {
    var t = item.getType(), q = null, type = 'Multiple choice';
    if (t == FormApp.ItemType.MULTIPLE_CHOICE) q = item.asMultipleChoiceItem();
    else if (t == FormApp.ItemType.CHECKBOX) q = item.asCheckboxItem();
    else if (t == FormApp.ItemType.LIST) q = item.asListItem();
    else if (t == FormApp.ItemType.TEXT || t == FormApp.ItemType.PARAGRAPH_TEXT) { rows.push({ q: item.getTitle(), o: [], c: '', type: 'Open' }); return; }
    else return;
    var opts = [], right = [];
    q.getChoices().forEach(function (c, i) { opts.push(c.getValue()); if (c.isCorrectAnswer()) right.push(String.fromCharCode(65 + i)); });
    widest = Math.max(widest, opts.length);
    rows.push({ q: item.getTitle(), o: opts, c: right.join(', '), type: right.length ? type : 'Poll' });
  });
  var head = ['Question'];
  for (var i = 0; i < widest; i++) head.push('Option ' + String.fromCharCode(65 + i));
  head.push('Correct', 'Type');
  var values = [head].concat(rows.map(function (r) {
    var line = [r.q];
    for (var i = 0; i < widest; i++) line.push(r.o[i] || '');
    return line.concat([r.c, r.type]);
  }));
  var sheet = SpreadsheetApp.create(form.getTitle() + ' (SkimQuiz)');
  sheet.getSheets()[0].getRange(1, 1, values.length, head.length).setValues(values);
  Logger.log('Open it, then File > Download > Microsoft Excel: ' + sheet.getUrl());
}`;

/* ---------- The dialog ---------- */
function openPasteImport() {
  $('#pasteImport')?.remove();
  const box = document.createElement('div');
  box.id = 'pasteImport';
  box.className = 'print-dialog';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', 'Bring in from Quizlet or Google Forms');
  box.innerHTML = `<form class="panel print-dialog-card paste-card">
    <h2>Bring in from Quizlet or Google Forms</h2>
    <div class="paste-tabs" role="tablist"><button type="button" role="tab" data-src="quizlet" aria-selected="true">Quizlet</button><button type="button" role="tab" data-src="forms" aria-selected="false">Google Forms</button></div>
    <div data-pane="quizlet">
      <p class="muted small">In Quizlet, open your set, choose <strong>⋯ › Export</strong>, copy the text and paste it here (term, Tab, definition on each line).</p>
      <label class="field" for="pasteTitle">Title</label><input id="pasteTitle" maxlength="100" placeholder="e.g. Spanish: food">
      <label class="field" for="pasteMode">Make it into</label>
      <select id="pasteMode"><option value="choice">A quiz: pick the right definition (4 choices)</option><option value="typed">A quiz: type the term</option><option value="flashcards">Flashcards</option></select>
    </div>
    <div data-pane="forms" hidden>
      <p class="muted small">Open the form (the page students fill in), press <strong>Ctrl+A</strong>, then <strong>Ctrl+C</strong>, and paste it here. Forms hides the right answers from people filling it in, so you tick them in the maker afterwards.</p>
      <details class="paste-script"><summary>Get the right answers too (2 minutes, for the form's owner)</summary>
        <ol class="small"><li>In the form's editor, open <strong>⋮ › Apps Script</strong>.</li><li>Paste this script, press <strong>Run</strong> and allow it.</li><li>Open the new spreadsheet it made (link in the log), choose <strong>File › Download › Microsoft Excel</strong>, and import that file in SkimQuiz.</li></ol>
        <textarea readonly rows="6" class="paste-script-text" translate="no">${escapeHTML(FORMS_SCRIPT)}</textarea>
        <button class="small-button" type="button" data-copy-script>Copy the script</button>
      </details>
    </div>
    <label class="field" for="pasteText">Pasted text</label>
    <textarea id="pasteText" rows="8" spellcheck="false" placeholder="Paste here"></textarea>
    <p class="muted small" id="pasteFound" aria-live="polite"></p>
    <div class="actions"><button class="button" type="button" data-paste-cancel>Cancel</button><button class="button button-primary" type="submit">Open in the maker</button></div>
  </form>`;
  document.body.append(box);
  let src = 'quizlet';
  const found = () => {
    const text = $('#pasteText', box).value;
    if (!text.trim()) {
      $('#pasteFound', box).textContent = '';
      return;
    }
    if (src === 'quizlet') {
      const cards = parseQuizlet(text);
      $('#pasteFound', box).textContent = cards.length
        ? `Found ${cards.length} card${cards.length === 1 ? '' : 's'}.`
        : 'No cards found. Each line needs a term and a definition separated by a Tab, " - ", a comma or a semicolon.';
    } else {
      const form = parseGoogleFormText(text);
      $('#pasteFound', box).textContent = form.questions.length
        ? `Found ${form.questions.length} question${form.questions.length === 1 ? '' : 's'}.`
        : 'No questions found. Copy the whole form page (Ctrl+A, Ctrl+C) and paste it again.';
    }
  };
  const setSrc = next => {
    src = next;
    $$('[data-src]', box).forEach(tab => tab.setAttribute('aria-selected', String(tab.dataset.src === src)));
    $$('[data-pane]', box).forEach(pane => {
      pane.hidden = pane.dataset.pane !== src;
    });
    found();
  };
  box.addEventListener('click', async event => {
    if (event.target === box || event.target.closest('[data-paste-cancel]')) {
      box.remove();
      return;
    }
    const tab = event.target.closest('[data-src]');
    if (tab) setSrc(tab.dataset.src);
    if (event.target.closest('[data-copy-script]')) {
      try {
        await navigator.clipboard.writeText(FORMS_SCRIPT);
        toast('Script copied.', 'success');
      } catch {
        $('.paste-script-text', box).select();
      }
    }
  });
  box.addEventListener('keydown', event => {
    if (event.key === 'Escape') box.remove();
  });
  $('#pasteText', box).addEventListener('input', () => {
    const text = $('#pasteText', box).value;
    // Pasted text that looks like a Google Form switches to the Forms tab by itself.
    if (src === 'quizlet' && !parseQuizlet(text).length && parseGoogleFormText(text).questions.length >= 2)
      setSrc('forms');
    else found();
  });
  $('form', box).addEventListener('submit', event => {
    event.preventDefault();
    const text = $('#pasteText', box).value;
    if (src === 'quizlet') {
      const cards = parseQuizlet(text);
      if (!cards.length) {
        toast('No cards found in the pasted text.', 'error');
        return;
      }
      if ($('#pasteMode', box).value === 'choice' && cards.length < 2) {
        toast('A choice quiz needs at least 2 cards.', 'error');
        return;
      }
      const md = quizletToMarkdown(
        cards,
        $('#pasteMode', box).value,
        $('#pasteTitle', box).value || 'Imported from Quizlet'
      );
      box.remove();
      state.editingId = null;
      state.editorReturn = null;
      setView('make');
      loadEditor(md, 'quizlet-import.md', true);
      state.dirty = true;
      toast(`Imported ${cards.length} card${cards.length === 1 ? '' : 's'}. Check them, then press Save.`, 'success');
      return;
    }
    const form = parseGoogleFormText(text);
    if (!form.questions.length) {
      toast('No questions found in the pasted text.', 'error');
      return;
    }
    box.remove();
    state.editingId = null;
    state.editorReturn = null;
    setView('make');
    loadEditor('', 'google-form-import.md', true);
    state.builder = {
      ...blankModel(),
      title: form.title.slice(0, 100),
      questions: form.questions.map(q =>
        q.typed
          ? { ...newQuestion(), kind: 'open', body: '', prompt: q.prompt }
          : { ...newQuestion(), prompt: q.prompt, options: q.options, correct: [] }
      ),
    };
    state.bqCur = 0;
    renderBuilder();
    state.dirty = true;
    const noAnswer = form.questions.filter(q => !q.typed).length;
    toast(
      `Imported ${form.questions.length} question${form.questions.length === 1 ? '' : 's'}.${noAnswer ? ' Tick the right answer of each one, then press Save.' : ''}`,
      'success'
    );
  });
  $('#pasteText', box).focus();
}
