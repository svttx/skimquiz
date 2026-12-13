/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

let editorBound = false;

// Bound once when the editor scripts (03-editor-library.js, 05-builder.js, etc.) are first loaded.
function bindEditorEvents() {
  if (editorBound) return;
  editorBound = true;
  bindGamePanel();
  $('#leaveSave').addEventListener('click', async () => {
    const done = state.leave;
    $('#leaveDialog').close();
    if ((await saveDraft()) && done) {
      state.leave = null;
      done();
    }
  });
  $('#leaveDiscard').addEventListener('click', () => {
    const done = state.leave;
    state.leave = null;
    $('#leaveDialog').close();
    if (done) done();
  });
  $('#leaveStay').addEventListener('click', () => {
    state.leave = null;
    $('#leaveDialog').close();
  });
  const markDirty = () => {
    state.dirty = true;
  };
  $('#markdownInput').addEventListener('input', markDirty);
  $('#templateButton').addEventListener('click', markDirty);
  $('#clearEditorButton').addEventListener('click', markDirty);
  $('#builderQuestions').addEventListener('input', markDirty);
  $('#builderQuestions').addEventListener('click', event => {
    if (event.target.closest('[data-bq]')) markDirty();
  });
  $('#bTitle').addEventListener('input', markDirty);
  [
    '#bSeconds',
    '#bCountdown',
    '#bPause',
    '#bAnimation',
    '#bDesign',
    '#bExamMinutes',
    '#bExamPool',
    '#bExamMix1',
    '#bExamMix2',
    '#bExamMix3',
    '#bPick',
    '#bRevealEnd',
    '#bMasteryMode',
    '#bRedemption',
    '#bShuffleQ',
    '#bShuffleO',
  ].forEach(id => $(id)?.addEventListener('change', markDirty));
  $('#addQuestion').addEventListener('click', markDirty);
  window.addEventListener('beforeunload', event => {
    if (state.dirty && draftExists()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  // Parsing and redrawing the preview on every keystroke blocks the next paint on a long quiz (and on a big paste), so it waits for a short pause in typing.
  let previewTimer = 0;
  $('#markdownInput').addEventListener('input', () => {
    window.clearTimeout(previewTimer);
    previewTimer = window.setTimeout(renderPreview, 150);
  });
  $('#mdToggle').addEventListener('click', () => {
    if (state.mode === 'build') switchToText();
    else switchToBuilder();
  });
  $('#bTitle').addEventListener('input', event => {
    state.builder.title = event.target.value;
  });
  $('#bSeconds').addEventListener('change', event => {
    state.builder.seconds = Number(event.target.value);
  });
  $('#bCountdown').addEventListener('change', event => {
    state.builder.countdown = Number(event.target.value);
  });
  $('#bPause').addEventListener('change', event => {
    state.builder.pause = Number(event.target.value);
  });
  $('#bAnimation').addEventListener('change', event => {
    state.builder.animation = event.target.value;
  });
  $('#bDesign')?.addEventListener('change', event => {
    state.builder.design = event.target.value;
    syncExamPoolUI();
    syncPickNote();
  });
  $('#bExamMinutes')?.addEventListener('change', event => {
    state.builder.examMinutes = Number(event.target.value);
  });
  $('#bExamPool')?.addEventListener('change', event => {
    state.builder.examPool = examPoolMode(event.target.value);
    syncExamPoolUI();
    syncPickNote();
  });
  ['#bExamMix1', '#bExamMix2', '#bExamMix3'].forEach((id, index) =>
    $(id)?.addEventListener('input', event => {
      const value = Number.parseInt(event.target.value, 10);
      state.builder.examMix = parseExamMix(state.builder.examMix);
      state.builder.examMix[index] = Number.isFinite(value) && value >= 0 ? Math.min(1000, value) : 0;
      markDirty();
      syncExamPoolUI();
    })
  );
  const editExam = fn => {
    state.builder.exam = parseExamConfig(state.builder.exam || {});
    fn(state.builder.exam);
    markDirty();
    syncExamPoolUI();
  };
  $('#bExamRule')?.addEventListener('change', e =>
    editExam(c => {
      c.rule = e.target.value;
    })
  );
  $('#bExamLives')?.addEventListener('input', e =>
    editExam(c => {
      c.lives = Math.max(1, Math.min(20, Number.parseInt(e.target.value, 10) || 1));
    })
  );
  $('#bExamBankStart')?.addEventListener('input', e =>
    editExam(c => {
      c.bankStart = Math.max(10, Math.min(3600, Number.parseInt(e.target.value, 10) || 10));
    })
  );
  $('#bExamBankBonus')?.addEventListener('input', e =>
    editExam(c => {
      c.bankBonus = Math.max(0, Math.min(120, Number.parseInt(e.target.value, 10) || 0));
    })
  );
  $('#bExamBankPenalty')?.addEventListener('input', e =>
    editExam(c => {
      c.bankPenalty = Math.max(0, Math.min(120, Number.parseInt(e.target.value, 10) || 0));
    })
  );
  $('#bExamSmart')?.addEventListener('change', e =>
    editExam(c => {
      c.smart = e.target.value;
    })
  );
  ['#bExamRatio1', '#bExamRatio2', '#bExamRatio3'].forEach((id, idx) =>
    $(id)?.addEventListener('input', e =>
      editExam(c => {
        c.ratio[idx] = Math.max(0, Math.min(100, Number.parseInt(e.target.value, 10) || 0));
      })
    )
  );
  $('#bExamResetMem')?.addEventListener('click', () => {
    if (typeof clearExamMemory === 'function')
      clearExamMemory({ title: state.builder.title, questions: state.builder.questions });
    toast('Exam seen/missed memory cleared.');
  });
  $('#bExamGrading')?.addEventListener('change', e =>
    editExam(c => {
      c.grading = e.target.checked;
    })
  );
  ['#bExamPts1', '#bExamPts2', '#bExamPts3'].forEach((id, idx) =>
    $(id)?.addEventListener('input', e =>
      editExam(c => {
        c.points[idx] = Math.max(0, Math.min(1000, Number.parseFloat(e.target.value) || 0));
      })
    )
  );
  $('#bExamPartial')?.addEventListener('change', e =>
    editExam(c => {
      c.partial = e.target.checked;
    })
  );
  $('#bExamPenalty')?.addEventListener('input', e =>
    editExam(c => {
      c.penalty = Math.max(0, Math.min(1000, Number.parseFloat(e.target.value) || 0));
    })
  );
  $('#bExamPass')?.addEventListener('input', e =>
    editExam(c => {
      c.pass = Math.max(0, Math.min(100, Number.parseInt(e.target.value, 10) || 0));
    })
  );
  $('#bExamGrades')?.addEventListener('input', e =>
    editExam(c => {
      c.grades = parseExamGrades(e.target.value);
    })
  );
  $('#bExamTopics')?.addEventListener('input', e =>
    editExam(c => {
      c.topics = parseExamTopics(e.target.value);
    })
  );
  $('#bExamConfidence')?.addEventListener('change', e =>
    editExam(c => {
      c.confidence = e.target.checked;
    })
  );
  $('#bExamConfWeights')?.addEventListener('input', e =>
    editExam(c => {
      c.confWeights = parseExamNums(e.target.value, 6, EXAM_DEFAULT_CONF, -100, 100, true);
    })
  );
  $('#bExamStages')?.addEventListener('input', e =>
    editExam(c => {
      c.stages = parseExamStages(e.target.value);
    })
  );
  $('#bExamStageLock')?.addEventListener('change', e =>
    editExam(c => {
      c.stageLock = e.target.checked;
    })
  );
  $('#bPick')?.addEventListener('input', event => {
    const value = Number.parseInt(event.target.value, 10);
    state.builder.pick = Number.isFinite(value) && value > 0 ? Math.min(1000, value) : 0;
    syncPickNote();
  });
  $('#bRevealEnd')?.addEventListener('change', event => {
    state.builder.revealEnd = event.target.checked;
  });
  $('#bMasteryMode')?.addEventListener('change', event => {
    state.builder.masteryMode = event.target.checked;
  });
  $('#bRedemption')?.addEventListener('change', event => {
    state.builder.redemption = event.target.checked;
  });
  $('#bShuffleQ')?.addEventListener('change', event => {
    state.builder.shuffle = event.target.checked;
  });
  $('#bShuffleO')?.addEventListener('change', event => {
    state.builder.shuffleOptions = event.target.checked;
  });
  $('#builderQuestions').addEventListener('input', builderInput);
  $('#builderQuestions').addEventListener('click', builderClick);
  $('#addFromBank')?.addEventListener('click', () => openQuestionBank());
  $('#addQuestion').addEventListener('click', () => {
    if (state.builder.questions.length >= 200) return toast('A quiz can contain up to 200 questions.', 'error');
    state.builder.questions.push(newQuestion());
    state.bqCur = state.builder.questions.length - 1;
    renderBuilder();
    $(`.bq[data-q="${state.builder.questions.length - 1}"] [data-f="prompt"]`)?.focus();
  });
  $('#downloadTextButton').addEventListener('click', downloadText);
  $('#downloadSheetButton')?.addEventListener('click', downloadSheet);
  $('#printTestButton')?.addEventListener('click', async () => {
    if (!builderGate()) return;
    let quiz;
    try {
      quiz = parseMarkdownQuiz($('#markdownInput').value);
    } catch (error) {
      toast(error.message, 'error');
      return;
    }
    if (quiz.type !== 'quiz') {
      toast('Only quizzes can be printed as a paper test.', 'error');
      return;
    }
    try {
      await ensurePrint();
      printQuizDialog(quiz);
    } catch (error) {
      toast(error.message, 'error');
    }
  });
  $('#templateButton').addEventListener('click', () => {
    $('#markdownInput').value = EXAMPLE_MARKDOWN;
    state.editingId = null;
    $('#editorFileName').textContent = 'quick-science-check.md';
    renderPreview();
  });
  $('#clearEditorButton').addEventListener('click', () => {
    $('#markdownInput').value = '';
    state.editingId = null;
    $('#editorFileName').textContent = 'untitled-quiz.md';
    renderPreview();
    setMessage('#editorMessage', 'Editor cleared.');
  });
  $('#validateButton').addEventListener('click', validateEditor);
  $('#saveButton').addEventListener('click', saveCurrentQuiz);
  $('#downloadButton').addEventListener('click', downloadMarkdown);
  $('#playLocalButton').addEventListener('click', async () => {
    const quiz = validateEditor();
    if (quiz) {
      await ensurePlay();
      startLocalQuiz(quiz);
    }
  });
  $('#hostButton').addEventListener('click', async () => {
    await ensureHost();
    hostLiveQuiz();
  });
  refreshRoomExpiry();
  refreshHomeworkDue();
  const settingsDialog = $('#quizSettingsDialog');
  const closeQuizSettings = () => {
    if (settingsDialog?.open) settingsDialog.close();
  };
  $('#quizSettingsButton')?.addEventListener('click', () => {
    refreshHomeworkClasses();
    refreshRoomExpiry();
    refreshHomeworkDue();
    if (typeof syncExamPoolUI === 'function') syncExamPoolUI();
    if (typeof syncPickNote === 'function') syncPickNote();
    qsSync();
    if (typeof settingsDialog?.showModal === 'function') settingsDialog.showModal();
  });
  bindQuizSettingsTabs();
  $$('[data-mk-view]').forEach(button =>
    button.addEventListener('click', () => {
      try {
        localStorage.setItem('skimquiz-maker-view', button.dataset.mkView);
      } catch {
        /* private mode */
      }
      syncBuilderView();
      if (button.dataset.mkView === 'one') builderGo(state.bqCur);
    })
  );
  // In "All questions", working inside a card makes it the current one in the list on the left.
  $('#builderQuestions')?.addEventListener('focusin', event => {
    const card = event.target.closest('.bq');
    if (!card || Number(card.dataset.q) === state.bqCur) return;
    state.bqCur = Number(card.dataset.q);
    $$('#builderQuestions .bq').forEach(other => other.classList.toggle('is-current', other === card));
    $$('#builderRail .mk-rail-item').forEach(item => {
      const on = Number(item.dataset.go) === state.bqCur;
      item.classList.toggle('is-current', on);
      item.setAttribute('aria-current', String(on));
    });
  });
  $('#builderRail')?.addEventListener('click', event => {
    const item = event.target.closest('[data-go]');
    if (item) builderGo(Number(item.dataset.go));
  });
  // "Give as homework" opens the settings on the Homework tab, where the due date and options are.
  $('#homeworkQuickButton')?.addEventListener('click', () => {
    $('#quizSettingsButton').click();
    qsShowTab('homework', true);
  });
  $('#quizSettingsClose')?.addEventListener('click', closeQuizSettings);
  settingsDialog?.addEventListener('click', event => {
    if (event.target === settingsDialog) closeQuizSettings();
  });
  $('#dialogHostButton')?.addEventListener('click', async () => {
    closeQuizSettings();
    await ensureHost();
    hostLiveQuiz();
  });
  $('#homeworkButton').addEventListener('click', async () => {
    closeQuizSettings();
    await ensureHomework();
    homeworkAssign();
  });
  $('#hwDue').addEventListener('focus', refreshHomeworkDue);
  $('#roomExpires').addEventListener('focus', refreshRoomExpiry);
  $('#imageInput').addEventListener('change', event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) attachImage(file);
  });
  $('#insertImageButton').addEventListener('click', () => pickImage({ mode: 'text' }));
}

function bindEvents() {
  const maybeLeave = next => (typeof askLeave === 'function' ? askLeave(next) : next());
  $$('[data-view]').forEach(button =>
    button.addEventListener('click', () =>
      maybeLeave(() => {
        if (button.dataset.view === 'homework') state.hw = null;
        setView(button.dataset.view);
      })
    )
  );
  $$('[data-go]').forEach(button =>
    button.addEventListener('click', () => maybeLeave(() => setView(button.dataset.go)))
  );
  $$('[data-back]').forEach(button => button.addEventListener('click', goBack));
  $('#makeBack').addEventListener('click', () => {
    if (typeof editorBack === 'function') editorBack();
    else setView('dashboard');
  });
  $$('[data-sheet-template]').forEach(button =>
    button.addEventListener('click', async () => {
      try {
        await ensureSheets();
        downloadQuizTemplate();
      } catch (error) {
        toast(error.message, 'error');
      }
    })
  );
  $$('[data-example-dl]').forEach(button =>
    button.addEventListener('click', async () => {
      await ensureEditor();
      downloadExample(button.dataset.exampleDl);
    })
  );
  $$('[data-make]').forEach(button =>
    button.addEventListener('click', async () => {
      if (button.dataset.make === 'import') {
        $('#fileInput').click();
        return;
      }
      await ensureEditor();
      pickMake(button.dataset.make);
    })
  );
  $('#makeContinue').addEventListener('click', async () => {
    await ensureEditor();
    showMake(true);
  });
  $('#importButton').addEventListener('click', () => $('#fileInput').click());
  $('#libraryImportButton').addEventListener('click', () => $('#fileInput').click());
  $('#dashImport').addEventListener('click', () => $('#fileInput').click());
  $('#fileInput').addEventListener('change', async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) {
      await ensureEditor();
      importMarkdown(file);
    }
  });
  $('#joinForm').addEventListener('submit', async event => {
    event.preventDefault();
    await ensurePlayer();
    joinLiveRoom(event);
  });
  $('#dashJoin').addEventListener('submit', event => {
    event.preventDefault();
    $('#roomCode').value = $('#dashCode').value;
    setView('join');
    $('#playerName').focus();
    ensurePlayer();
  });
  $('#librarySearch').addEventListener('input', renderLibrary);
  $('#libraryFolders')?.addEventListener('click', event => {
    const chip = event.target.closest('[data-folder]');
    if (!chip) return;
    state.libraryFolder = chip.dataset.folder;
    renderLibrary();
  });
  $('#clearLibraryButton').addEventListener('click', async () => {
    if (!window.confirm('Delete every quiz saved in this browser? This cannot be undone.')) return;
    await dbTransaction('readwrite', store => store.clear());
    await refreshLibrary();
    await ensureMedia();
    await pruneMedia();
    toast('Local library cleared.');
  });
  $('#exitPlayButton').addEventListener('click', () => {
    const kind = activeSession();
    if (kind && !quitSession(kind)) return;
    if (typeof stopLocalTimer === 'function') stopLocalTimer();
    else {
      window.clearTimeout(state.localTimer);
      state.localTimer = null;
    }
    state.localRun = null;
    setView('dashboard');
  });
  $('#exitRemoteButton')?.addEventListener('click', () => setView('dashboard'));
  $('#exitLiveButton')?.addEventListener('click', () => {
    if (activeSession()) setView('dashboard');
    else leaveLiveRoom();
  });
  // Closing the tab or refreshing in the middle of a quiz: warn first, and a homework run still reaches the leaderboard.
  window.addEventListener('beforeunload', event => {
    if (activeSession()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  document.addEventListener('visibilitychange', () => {
    // Phones often close a background tab without any warning: save as soon as the page is hidden.
    if (
      document.visibilityState === 'hidden' &&
      state.localRun?.homework &&
      typeof hwProgressSave === 'function' &&
      localResumable(state.localRun.quiz)
    )
      hwProgressSave(state.localRun, { now: true });
  });
  window.addEventListener('pagehide', event => {
    if (
      event.persisted ||
      activeSession() !== 'local' ||
      !state.localRun?.homework ||
      typeof homeworkQuit !== 'function'
    )
      return;
    // A closed tab, a reload or a phone that kills the browser is not "leaving": save where the student is, and carry on next time.
    if (typeof localResumable === 'function' && localResumable(state.localRun.quiz)) {
      hwProgressSave(state.localRun, { now: true });
      return;
    }
    homeworkQuit(state.localRun);
  });
  $('#exitHostButton').addEventListener('click', () => {
    if (typeof hostLeave === 'function') hostLeave();
    else setView('dashboard');
  });
  document.addEventListener('click', event => {
    if (event.target.closest('[data-p2p-download]') && typeof playerP2PStart === 'function') playerP2PStart();
  });
  document.addEventListener('click', async event => {
    const action = event.target.closest('[data-action]');
    if (!action) return;
    const { id, action: actionName } = action.dataset;
    if (actionName === 'edit') {
      await ensureEditor();
      await editQuiz(id);
    } else if (actionName === 'settings') {
      await ensureEditor();
      await editQuiz(id);
      refreshRoomExpiry();
      refreshHomeworkDue();
      const dlg = $('#quizSettingsDialog');
      qsSync();
      if (typeof dlg?.showModal === 'function') dlg.showModal();
    } else if (actionName === 'play') {
      await ensurePlay();
      const record = await getQuizRecord(id);
      if (record) startLocalQuiz(record);
    } else if (actionName === 'download') {
      await ensureMedia();
      const record = await getQuizRecord(id);
      if (record)
        await exportMarkdown(record.raw, `${record.title.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'quiz'}.md`);
    } else if (actionName === 'share') {
      await ensureShare();
      await openShareDialog(id);
    } else if (actionName === 'duplicate') await duplicateQuiz(id);
    else if (actionName === 'folder') await moveQuizToFolder(id);
    else if (actionName === 'delete' && window.confirm('Delete this quiz from your local library?'))
      await deleteQuiz(id);
  });
  window.addEventListener('online', updateConnection);
  window.addEventListener('offline', updateConnection);
}

/* ---------- Quiz settings dialog: tabs, ready setups and the one-line summary ---------- */
let qsCurrentTab = 'basics';
const qsTabs = () => $$('#quizSettingsDialog [data-qs-tab]');

// Shows one tab. With no name it keeps the current tab, or moves to the first visible one when the current is hidden.
function qsShowTab(name = qsCurrentTab, focus = false) {
  const tabs = qsTabs();
  const visible = tabs.filter(tab => !tab.hidden);
  if (!visible.length) return;
  const target = visible.find(tab => tab.dataset.qsTab === name) || visible[0];
  qsCurrentTab = target.dataset.qsTab;
  tabs.forEach(tab => {
    const on = tab === target;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    const panel = document.getElementById(tab.getAttribute('aria-controls'));
    if (panel) panel.hidden = !on;
  });
  if (focus) target.focus();
}

// The line under the dialog title: what kind of game this is, at a glance.
function qsSync() {
  const b = state.builder || {};
  const parts = [];
  if (b.design) parts.push(b.design === 'exam-night' ? 'Exam, dark' : 'Exam');
  parts.push(
    Number(b.seconds)
      ? `${Number(b.seconds) >= 60 ? `${Number(b.seconds) / 60} min` : `${Number(b.seconds)} s`} per question`
      : 'No timer'
  );
  if ($('#bShuffleQ')?.checked) parts.push('shuffled');
  if ($('#bRevealEnd')?.checked) parts.push('answers at the end');
  if ($('#bMasteryMode')?.checked) parts.push('practise until learned');
  const summary = $('#qsSummary');
  if (summary) summary.innerHTML = parts.map(part => `<span>${escapeHTML(part)}</span>`).join(' · ');
  const reset = $('#qsResetDefaults');
  if (reset) reset.hidden = !localStorage.getItem(QUIZ_DEFAULTS_KEY);
  const examHint = $('#qsExamHint');
  if (examHint) examHint.hidden = Boolean($('#bDesign')?.value);
}

const qsSetChecked = (id, on) => {
  const box = $(id);
  if (box && box.checked !== on) {
    box.checked = on;
    box.dispatchEvent(new Event('change', { bubbles: true }));
  }
};
const qsSetValue = (id, value) => {
  const field = $(id);
  if (field && field.value !== String(value)) {
    field.value = String(value);
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }
};
const qsSetToggle = (id, on) => {
  const button = $(id);
  if (button && (button.getAttribute('aria-pressed') === 'true') !== on) button.click();
};
const qsPoints = preset => $(`#roomGame [data-g="preset:${preset}"]`)?.click();

// One click sets several options at once. Every option stays editable afterwards in its own tab.
const QS_PRESETS = {
  game: () => {
    qsSetChecked('#bRedemption', true);
    qsSetValue('#bDesign', '');
    qsSetChecked('#bShuffleQ', true);
    qsSetChecked('#bShuffleO', true);
    qsSetChecked('#bRevealEnd', false);
    qsSetChecked('#bMasteryMode', false);
    if (!Number($('#bSeconds')?.value)) qsSetValue('#bSeconds', 20);
    qsPoints('game');
    qsSetToggle('#gStreakOn', true);
  },
  test: () => {
    qsSetChecked('#bRedemption', false);
    qsSetValue('#bDesign', '');
    qsSetChecked('#bShuffleQ', true);
    qsSetChecked('#bShuffleO', true);
    qsSetChecked('#bRevealEnd', true);
    qsSetChecked('#bMasteryMode', false);
    qsPoints('test');
    ['#gStreakOn', '#gBoost', '#gShield', '#gSpeed'].forEach(id => qsSetToggle(id, false));
  },
  exam: () => {
    qsSetChecked('#bRedemption', false);
    qsSetValue('#bDesign', 'exam');
    qsSetChecked('#bShuffleQ', true);
    qsSetChecked('#bShuffleO', true);
    qsSetChecked('#bRevealEnd', true);
    qsSetChecked('#bMasteryMode', false);
    qsPoints('test');
    ['#gStreakOn', '#gBoost', '#gShield', '#gSpeed'].forEach(id => qsSetToggle(id, false));
  },
  study: () => {
    qsSetChecked('#bRedemption', false);
    qsSetValue('#bDesign', '');
    qsSetChecked('#bRevealEnd', false);
    qsSetChecked('#bMasteryMode', true);
    qsSetValue('#bSeconds', 0);
    qsPoints('test');
    ['#gStreakOn', '#gBoost', '#gShield', '#gSpeed'].forEach(id => qsSetToggle(id, false));
  },
};

function bindQuizSettingsTabs() {
  const dialog = $('#quizSettingsDialog');
  if (!dialog) return;
  const tablist = dialog.querySelector('[role="tablist"]');
  tablist.addEventListener('click', event => {
    const tab = event.target.closest('[data-qs-tab]');
    if (tab) qsShowTab(tab.dataset.qsTab);
  });
  // Arrow keys move between tabs, as screen readers expect (only while focus is on the tab row).
  tablist.addEventListener('keydown', event => {
    const keys = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };
    if (!(event.key in keys) && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const visible = qsTabs().filter(tab => !tab.hidden);
    const index = visible.findIndex(tab => tab.dataset.qsTab === qsCurrentTab);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? visible.length - 1
          : (index + keys[event.key] + visible.length) % visible.length;
    qsShowTab(visible[next].dataset.qsTab, true);
  });
  dialog.querySelectorAll('[data-qs-preset]').forEach(button =>
    button.addEventListener('click', () => {
      QS_PRESETS[button.dataset.qsPreset]?.();
      dialog
        .querySelectorAll('[data-qs-preset]')
        .forEach(other => other.classList.toggle('is-picked', other === button));
      state.dirty = true;
      qsSync();
      toast(
        `${button.querySelector('strong').textContent}: settings applied. You can still change each one.`,
        'success'
      );
    })
  );
  dialog.addEventListener('change', qsSync);
  $('#qsSaveDefaults')?.addEventListener('click', () => {
    const b = state.builder || {};
    const saved = {};
    for (const key of QUIZ_DEFAULT_FIELDS) if (key in b) saved[key] = b[key];
    const lines = gameLines(roomGameRules()).trim().split('\n').filter(Boolean);
    saved.game = {
      meta: Object.fromEntries(
        lines.map(line => {
          const at = line.indexOf(':');
          return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
        })
      ),
    };
    hwSet(QUIZ_DEFAULTS_KEY, saved);
    qsSync();
    toast('Saved. Every new quiz you make starts with these settings.', 'success');
  });
  $('#qsResetDefaults')?.addEventListener('click', () => {
    localStorage.removeItem(QUIZ_DEFAULTS_KEY);
    qsSync();
    toast('New quizzes start with the standard settings again.');
  });
  qsShowTab('basics');
}
