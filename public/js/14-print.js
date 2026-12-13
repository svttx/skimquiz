/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* Paper test: any quiz printed (or saved as PDF from the print dialog) for a room without phones or Wi-Fi.
   Up to 4 versions (A–D) with their own question and option order, so neighbours cannot copy, a name/class/date line, a line to
   write typed answers on, and an answer key page per version for the teacher. Built in the browser; nothing leaves the device. */
const PRINT_LETTERS = 'ABCDEFGHIJKL';

function printVersion(quiz, opts, index) {
  const shuffleQ = opts.shuffleQuestions && (index > 0 || quiz.shuffleQuestions);
  const order = shuffleQ ? shuffleArray(quiz.questions.map((_, i) => i)) : quiz.questions.map((_, i) => i);
  return order.map(orig => {
    const q = quiz.questions[orig];
    if (isText(q)) return { ...q, orig, answer: (q.accepted || []).map(qkRangeText).join(' / ') };
    if (isSpecial(q)) {
      const copy = qkPrepare(q, opts.shuffleOptions && index > 0);
      return { ...copy, orig, answer: qkPrintAnswer(copy) };
    } // order and match are always mixed up on paper
    const right = correctOf(q);
    const perm =
      opts.shuffleOptions && index > 0 ? shuffleArray(q.options.map((_, i) => i)) : q.options.map((_, i) => i);
    const options = perm.map(from => q.options[from]);
    const keys = perm.map((from, at) => (right.includes(from) ? at : -1)).filter(at => at >= 0);
    return { ...q, orig, options, answer: keys.map(at => PRINT_LETTERS[at]).join(', ') };
  });
}

function printSheetHTML(quiz, opts) {
  const versions = Array.from({ length: opts.versions }, (_, i) => printVersion(quiz, opts, i));
  const head =
    letter => `<header class="pt-head"><div><h1>${escapeHTML(quiz.title)}</h1>${quiz.description ? `<p>${escapeHTML(quiz.description)}</p>` : ''}</div>${opts.versions > 1 ? `<div class="pt-version">Version ${letter}</div>` : ''}</header>
    ${opts.nameLine ? '<div class="pt-name"><span>Name: <i></i></span><span>Class: <i></i></span><span>Date: <i></i></span></div>' : ''}`;
  const papers = versions
    .map(
      (list, v) =>
        `<section class="pt-paper">${head(PRINT_LETTERS[v])}<ol class="pt-questions">${list
          .map(
            q =>
              `<li class="pt-q"><div class="pt-prompt">${richText(q.prompt)}${q.multi ? ' <em>(choose all that apply)</em>' : ''}</div>${q.image ? mediaHTML(q.image) : ''}${
                isSpecial(q)
                  ? qkPrintHTML(q)
                  : isText(q)
                    ? '<div class="pt-line">Answer:<i></i></div>'
                    : `<ol class="pt-options">${q.options.map((option, at) => `<li><span class="pt-box">${PRINT_LETTERS[at]}</span>${richText(option)}</li>`).join('')}</ol>`
              }</li>`
          )
          .join('')}</ol></section>`
    )
    .join('');
  const keys = opts.answerKey
    ? `<section class="pt-paper pt-key"><header class="pt-head"><div><h1>Answer key</h1><p>${escapeHTML(quiz.title)}</p></div></header>${versions.map((list, v) => `<div class="pt-key-version">${opts.versions > 1 ? `<h2>Version ${PRINT_LETTERS[v]}</h2>` : ''}<ol>${list.map(q => `<li>${richText(q.answer)}${q.explanation && opts.explanations ? ` <span class="pt-why">${richText(q.explanation)}</span>` : ''}</li>`).join('')}</ol></div>`).join('')}</section>`
    : '';
  return papers + keys;
}

function printQuizDialog(quiz) {
  if (!quiz?.questions?.length) {
    toast('This quiz has no questions to print.', 'error');
    return;
  }
  $('#printDialog')?.remove();
  const box = document.createElement('div');
  box.id = 'printDialog';
  box.className = 'print-dialog';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-labelledby', 'printDialogTitle');
  box.innerHTML = `<form class="panel print-dialog-card">
    <h2 id="printDialogTitle">Print a paper test</h2>
    <p class="muted small">${quiz.questions.length} question${quiz.questions.length === 1 ? '' : 's'}. In the print window you can also choose "Save as PDF".</p>
    <label class="field" for="ptVersions">Versions</label>
    <select id="ptVersions"><option value="1">1 version</option><option value="2" selected>2 versions (A, B)</option><option value="3">3 versions (A, B, C)</option><option value="4">4 versions (A–D)</option></select>
    <label class="pt-check"><input type="checkbox" id="ptShuffleQ" checked> Different question order in each version</label>
    <label class="pt-check"><input type="checkbox" id="ptShuffleO" checked> Different answer order in each version</label>
    <label class="pt-check"><input type="checkbox" id="ptName" checked> Name, class and date lines</label>
    <label class="pt-check"><input type="checkbox" id="ptKey" checked> Answer key page (for you)</label>
    <label class="pt-check"><input type="checkbox" id="ptWhy"> Explanations in the answer key</label>
    <div class="actions"><button class="button button-primary" type="submit">Print</button><button class="button" type="button" id="ptCancel">Cancel</button></div>
  </form>`;
  document.body.append(box);
  const close = () => box.remove();
  $('#ptCancel', box).addEventListener('click', close);
  box.addEventListener('click', event => {
    if (event.target === box) close();
  });
  box.addEventListener('keydown', event => {
    if (event.key === 'Escape') close();
  });
  $('#ptVersions', box).focus();
  $('form', box).addEventListener('submit', async event => {
    event.preventDefault();
    const opts = {
      versions: Math.max(1, Math.min(4, Number($('#ptVersions', box).value) || 1)),
      shuffleQuestions: $('#ptShuffleQ', box).checked,
      shuffleOptions: $('#ptShuffleO', box).checked,
      nameLine: $('#ptName', box).checked,
      answerKey: $('#ptKey', box).checked,
      explanations: $('#ptWhy', box).checked,
    };
    close();
    await printQuiz(quiz, opts);
  });
}

async function printQuiz(quiz, opts) {
  $('#printTest')?.remove();
  const sheet = document.createElement('div');
  sheet.id = 'printTest';
  sheet.className = 'print-test';
  sheet.innerHTML = printSheetHTML(quiz, opts);
  document.body.append(sheet);
  if (typeof hydrateMedia === 'function') {
    try {
      await hydrateMedia(sheet);
    } catch {
      /* pictures that cannot load are left out */
    }
  }
  await Promise.all(
    $$('img', sheet).map(img =>
      img.complete
        ? null
        : new Promise(resolve => {
            img.onload = resolve;
            img.onerror = resolve;
            window.setTimeout(resolve, 3000);
          })
    )
  );
  document.body.classList.add('printing-test');
  const done = () => {
    document.body.classList.remove('printing-test');
    sheet.remove();
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  window.print();
  window.setTimeout(() => {
    if (document.body.classList.contains('printing-test') && !window.matchMedia('print').matches) done();
  }, 60000);
}
