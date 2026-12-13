/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

function renderPreview() {
  const source = $('#markdownInput').value;
  $('#editorLineCount').textContent = `${source ? source.split(/\r?\n/).length : 0} lines`;
  const body = $('#previewBody');
  const previewTitle = $('#previewTitle');
  const previewCount = $('#previewCount');
  if (!source.trim()) {
    previewTitle.textContent = 'Untitled quiz';
    previewCount.textContent = '0 questions';
    body.innerHTML =
      '<div class="preview-placeholder"><span>◌</span><strong>Nothing to preview yet</strong><p>Add Markdown questions to see them here.</p></div>';
    setMessage('#validationStatus', 'Ready for your content');
    syncEditorType('quiz');
    return;
  }
  try {
    const quiz = parseMarkdownQuiz(source);
    previewTitle.textContent = quiz.title;
    previewCount.textContent = contentUnit(quiz);
    syncEditorType(quiz.type);
    if (quiz.type !== 'quiz') {
      body.innerHTML = formatPreviewHTML(quiz);
      hydrateMedia(body);
      setMessage('#validationStatus', `✓ Valid ${CONTENT_TYPES[quiz.type].label.toLowerCase()}`, 'success');
      return;
    }
    body.innerHTML =
      quiz.questions
        .slice(0, 5)
        .map(
          (question, index) => `
      <article class="preview-question">
        <div class="preview-question-top"><span>QUESTION ${String(index + 1).padStart(2, '0')}</span><span>${isSpecial(question) ? escapeHTML(QK_LABEL[question.kind].toUpperCase()) : isText(question) ? 'TYPE ANSWER' : `${question.options.length} OPTIONS`}</span></div>
        <h3>${richText(question.prompt)}</h3>
        ${mediaHTML(question.image)}
        ${isSpecial(question) ? (answerText(question) ? `<div class="preview-option ${isScored(question) ? 'correct' : ''}">${richText(answerText(question))}</div>` : '') : isText(question) ? `<div class="preview-option correct">= ${escapeHTML(question.accepted.join(' / '))}</div>` : question.options.map((option, optionIndex) => `<div class="preview-option ${correctOf(question).includes(optionIndex) ? 'correct' : ''}">${richText(option)}</div>`).join('')}
      </article>`
        )
        .join('') +
      (quiz.questions.length > 5
        ? `<div class="preview-placeholder"><p>+ ${quiz.questions.length - 5} more questions</p></div>`
        : '');
    hydrateMedia(body);
    setMessage('#validationStatus', '✓ Valid quiz', 'success');
  } catch (error) {
    previewTitle.textContent = 'Needs attention';
    previewCount.textContent = 'Not ready';
    syncEditorType(rawContentType(source));
    body.innerHTML = `<div class="preview-placeholder"><span>!</span><strong>Quiz needs a quick fix</strong><p>${escapeHTML(error.message)}</p></div>`;
    setMessage('#validationStatus', 'Validation needed', 'error');
  }
}

function validateEditor() {
  if (!builderGate()) return null;
  try {
    const quiz = parseMarkdownQuiz($('#markdownInput').value);
    const twin = (quiz.questions || []).findIndex(q => duplicateOptions(q.options).length);
    if (twin >= 0) throw new Error(`Question ${twin + 1}: ${dupMessage(quiz.questions[twin])}`);
    setMessage('#editorMessage', `✓ ${quiz.title} is valid — ${contentUnit(quiz)}.`, 'success');
    toast(`${CONTENT_TYPES[quiz.type].label} is valid and ready.`, 'success');
    return quiz;
  } catch (error) {
    setMessage('#editorMessage', error.message, 'error');
    toast(error.message, 'error');
    return null;
  }
}

function currentFileName() {
  const title = ($('#markdownInput').value.match(/^title\s*:\s*(.+)$/im)?.[1] || 'untitled-quiz')
    .replace(/["']/g, '')
    .trim();
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 50);
  return `${slug || 'untitled-quiz'}.md`;
}

async function downloadMarkdown() {
  if (!builderGate()) return;
  const source = $('#markdownInput').value;
  if (!source.trim()) return toast('There is no Markdown to download yet.', 'error');
  await exportMarkdown(source, currentFileName());
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
async function importMarkdown(file) {
  if (!file) return;
  if (/\.(xlsx|xls|csv)$/i.test(file.name) || file.type === 'text/csv' || file.type === XLSX_MIME) {
    try {
      await ensureSheets();
      const sheet = await sheetFileToQuiz(file);
      state.editingId = null;
      state.editorReturn = null;
      setView('make');
      loadEditor(sheet.markdown, `${file.name.replace(/\.[^.]+$/, '')}.md`, true);
      toast(`Imported ${sheet.count} question${sheet.count === 1 ? '' : 's'}. Check them, then press Save.`, 'success');
      if (sheet.extra)
        toast(
          `A quiz holds up to 200 questions, so the first 200 were imported and ${sheet.extra} more were left out. Split the sheet into two files for the rest.`,
          'error'
        );
      if (sheet.skipped.length)
        toast(
          `Skipped ${sheet.skipped.length} row${sheet.skipped.length === 1 ? '' : 's'} with no right answer, fewer than 2 options, or a type SkimQuiz cannot read from a sheet: rows ${sheet.skipped.map(r => r.row).join(', ')}.`,
          'error'
        );
    } catch (error) {
      toast(error.message || 'Could not read that file.', 'error');
    }
    return;
  }
  if (!/\.(md|markdown|txt)$/i.test(file.name) && !file.type.includes('text')) {
    toast('Choose an Excel, CSV, Markdown or plain-text file.', 'error');
    return;
  }
  try {
    const text = await absorbInlineImages(await file.text());
    state.editingId = null;
    state.editorReturn = null;
    setView('make');
    loadEditor(text, file.name, true);
    toast(`Imported ${file.name}.`, 'success');
  } catch (error) {
    toast(`Could not read that file: ${error.message}`, 'error');
  }
}

async function saveCurrentQuiz() {
  if (!builderGate()) return null;
  let source = $('#markdownInput').value;
  try {
    const absorbed = await absorbInlineImages(source);
    if (absorbed !== source) {
      source = absorbed;
      $('#markdownInput').value = source;
    }
  } catch (error) {
    toast(error.message, 'error');
    return null;
  }
  let quiz;
  try {
    quiz = parseMarkdownQuiz(source);
  } catch (error) {
    setMessage('#editorMessage', error.message, 'error');
    toast(error.message, 'error');
    return null;
  }
  let size;
  try {
    size = await quizSizeInfo(source);
  } catch (error) {
    toast(`Could not measure the quiz: ${error.message}`, 'error');
    return null;
  }
  if (size.tier === 'blocked') {
    const message = quizBlockedMessage(size);
    setMessage('#editorMessage', message, 'error');
    toast(message, 'error');
    return null;
  }
  const record = {
    id: state.editingId || makeId(),
    title: quiz.title,
    description: quiz.description,
    type: quiz.type,
    questionCount: contentCount(quiz),
    secondsPerQuestion: quiz.secondsPerQuestion ?? 0,
    raw: source,
    updatedAt: Date.now(),
    draft: false,
  };
  try {
    await saveQuizRecord(record);
    state.editingId = record.id;
    state.dirty = false;
    $('#editorFileName').textContent = currentFileName();
    setMessage(
      '#editorMessage',
      `Saved locally on this device.${size.tier === 'p2p' ? ` Quiz size ${formatBytes(size.total)}: in a live room, players download the pictures straight from the host.` : ''}`,
      'success'
    );
    toast('Saved to your local library.', 'success');
    return { ...record, parsed: quiz };
  } catch (error) {
    toast(`Could not save locally: ${error.message}`, 'error');
    return null;
  }
}

async function editQuiz(id) {
  const record = await getQuizRecord(id);
  if (!record) return;
  state.editingId = record.id;
  state.editorReturn = state.view;
  setView('make');
  loadEditor(
    record.raw,
    `${record.title.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'quiz'}.md`,
    true,
    Boolean(record.draft)
  );
}

const TF_MARKDOWN = `---
title: True or false
description: A quick true-or-false round
seconds_per_question: 15
shuffle_questions: false
---

## Water boils at 100 °C at sea level.
- [x] True
- [ ] False
> Explanation: At standard atmospheric pressure, pure water boils at 100 °C.

## The Sun is a planet.
- [ ] True
- [x] False
> Explanation: The Sun is a star.

## Lightning never strikes the same place twice.
- [ ] True
- [x] False
> Explanation: Tall structures such as the Empire State Building are struck many times a year.
`;

// Preview pane for the formats that are not quizzes.
function formatPreviewHTML(content) {
  const more = (shown, total, unit) =>
    total > shown ? `<div class="preview-placeholder"><p>+ ${total - shown} more ${unit}s</p></div>` : '';
  if (content.type === 'lesson') {
    return (
      content.slides
        .slice(0, 5)
        .map(
          (slide, index) =>
            `<article class="preview-question"><div class="preview-question-top"><span>SLIDE ${String(index + 1).padStart(2, '0')}</span><span>${slide.notes ? 'HOST NOTES' : ''}</span></div><h3>${escapeHTML(slide.title)}</h3>${mediaHTML(slide.image)}${slideBodyHTML(slide.blocks)}</article>`
        )
        .join('') + more(5, content.slides.length, 'slide')
    );
  }
  if (content.type === 'flashcards') {
    return (
      content.cards
        .slice(0, 5)
        .map(
          (card, index) =>
            `<article class="preview-question"><div class="preview-question-top"><span>CARD ${String(index + 1).padStart(2, '0')}</span><span>FRONT / BACK</span></div><h3>${richText(card.front)}</h3>${mediaHTML(card.image)}<div class="preview-option correct">${richText(card.back).replace(/\n/g, '<br>')}</div></article>`
        )
        .join('') + more(5, content.cards.length, 'card')
    );
  }
  if (content.type === 'tickets') {
    return (
      content.tickets
        .slice(0, 5)
        .map(
          (t, index) =>
            `<article class="preview-question"><div class="preview-question-top"><span>TICKET #${index + 1}</span><span>${t.anchors.length} ANCHOR${t.anchors.length === 1 ? '' : 'S'}</span></div><h3>${escapeHTML(t.title)}</h3>${mediaHTML(t.image)}${t.anchors.length ? `<ul class="slide-list">${t.anchors.map(a => `<li>${escapeHTML(a)}</li>`).join('')}</ul>` : ''}<div class="preview-option correct">${escapeHTML(t.answer.length > 220 ? `${t.answer.slice(0, 220)}…` : t.answer)}</div></article>`
        )
        .join('') + more(5, content.tickets.length, 'ticket')
    );
  }
  const text = content.passage.join(' ');
  const passage = `<article class="preview-question"><div class="preview-question-top"><span>PASSAGE</span><span>${content.passage.length} PARAGRAPH${content.passage.length === 1 ? '' : 'S'}</span></div><p>${escapeHTML(text.length > 320 ? `${text.slice(0, 320)}…` : text)}</p></article>`;
  return (
    passage +
    content.questions
      .slice(0, 3)
      .map(
        (question, index) =>
          `<article class="preview-question"><div class="preview-question-top"><span>QUESTION ${String(index + 1).padStart(2, '0')}</span><span>${isSpecial(question) ? escapeHTML(QK_LABEL[question.kind].toUpperCase()) : isText(question) ? 'TYPE ANSWER' : `${question.options.length} OPTIONS`}</span></div><h3>${richText(question.prompt)}</h3>${isText(question) ? `<div class="preview-option correct">= ${escapeHTML(question.accepted.join(' / '))}</div>` : question.options.map((option, optionIndex) => `<div class="preview-option ${correctOf(question).includes(optionIndex) ? 'correct' : ''}">${richText(option)}</div>`).join('')}</article>`
      )
      .join('') +
    more(3, content.questions.length, 'question')
  );
}

// Bullets and paragraphs of one slide (also used when playing a lesson).
function slideBodyHTML(blocks) {
  let html = '';
  let open = false;
  for (const block of blocks) {
    if (block.k === 'li') {
      if (!open) {
        html += '<ul class="slide-list">';
        open = true;
      }
      html += `<li>${escapeHTML(block.text)}</li>`;
    } else {
      if (open) {
        html += '</ul>';
        open = false;
      }
      html += `<p class="slide-text">${escapeHTML(block.text)}</p>`;
    }
  }
  return html + (open ? '</ul>' : '');
}

// The editor buttons follow the format: lessons can be hosted live; tickets are memorized on this device.
function syncEditorType(type) {
  const label = {
    quiz: ['Play locally', 'Host live quiz'],
    lesson: ['Preview slides', 'Host live lesson'],
    passage: ['Read and answer', 'Host live passage'],
    flashcards: ['Study cards', 'Host live flashcards'],
    tickets: ['Memorize tickets', ''],
  }[type] || ['Play locally', 'Host live quiz'];
  $('#playLocalButton').textContent = label[0];
  $('#hostButton').hidden = !label[1];
  if (label[1]) $('#hostButton').textContent = label[1];
  $('#mdToggle').hidden = type !== 'quiz';
  $('#downloadTextButton').hidden = type !== 'quiz';
  if ($('#downloadSheetButton')) $('#downloadSheetButton').hidden = type !== 'quiz';
  if ($('#printTestButton')) $('#printTestButton').hidden = type !== 'quiz';
  const noQuizOpts = type === 'lesson' || type === 'flashcards' || type === 'tickets';
  // Settings dialog: lessons, flashcards and tickets have no quiz options, so their tabs and ready setups are hidden.
  $$('#quizSettingsDialog [data-quiz-only]').forEach(node => {
    node.hidden = noQuizOpts;
  });
  loadGamePanel();
  const homework = type === 'quiz' || type === 'passage';
  $('#homeworkRow').hidden = !homework;
  $('#qsHomeworkHint').hidden = homework;
  $('#qsTab-homework').hidden = !homework;
  $('#homeworkQuickButton').hidden = !homework;
  if (typeof qsShowTab === 'function') qsShowTab();
}
