/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';
/* Full library backup and restore (Settings -> Storage and privacy). Lazy-loaded by ensureBackup() in 01-core.js.
   One payload: { v, app, exportedAt, quizzes: [records], media: [{id, data}], local: {key: value} }.
   `local` carries the homework list (with each homework's teacher token), share delete tokens, recent leaderboards and the
   student's own homework results and practice history, all of which live in localStorage rather than IndexedDB.

   Two ways to move it:
   - a .json file (Export / Import backup): nothing leaves the device unless the person sends the file;
   - "Send to another device": the payload is gzipped and AES-GCM encrypted here, uploaded like a shared quiz (POST /api/share,
     25 MB at most), and opened with a one-time link /#move=ID.KEY.TOKEN (also shown as a QR code). The key and the delete token
     live only after the #, which browsers never send to the server. The receiving device deletes the server copy right after
     restoring it; if nobody opens it, it expires with the other shares after 30 days. */

const BACKUP_MAX_BYTES = 300 * 1024 * 1024;
const MOVE_MAX_BYTES = 25 * 1024 * 1024;
// localStorage entries worth carrying to another device (exact keys and key prefixes). Settings like theme stay per device.
const BACKUP_LOCAL_KEYS = [
  'skimquiz-homework',
  'skimquiz-shares',
  'skimquiz-boards',
  'skimquiz-hw-name',
  'skimquiz-classes',
];
const BACKUP_LOCAL_PREFIXES = ['skimquiz-hw-done-', 'skimquiz-hw-pid-', 'skimquiz-hw-runs-'];
const backupLocalKeyOk = key =>
  typeof key === 'string' &&
  key.length <= 120 &&
  (BACKUP_LOCAL_KEYS.includes(key) ||
    BACKUP_LOCAL_PREFIXES.some(prefix => key.startsWith(prefix) && /^[\w-]+$/.test(key.slice(prefix.length))));

function backupReadAll(storeName) {
  return new Promise((resolve, reject) => {
    if (!state.db) return reject(new Error('Local database is not ready.'));
    const out = [];
    const tx = state.db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      out.push(c.value);
      c.continue();
    };
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error || new Error('Could not read local storage.'));
  });
}

function backupPutAll(storeName, records) {
  return new Promise((resolve, reject) => {
    if (!records.length) return resolve();
    const tx = state.db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    records.forEach(record => store.put(record));
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(
        tx.error?.name === 'QuotaExceededError'
          ? new Error('This browser is out of storage space.')
          : tx.error || new Error('Could not save.')
      );
  });
}

function backupReadLocal() {
  const out = {};
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (backupLocalKeyOk(key)) out[key] = localStorage.getItem(key);
    }
  } catch {
    /* private mode: nothing to carry */
  }
  return out;
}

async function collectBackup() {
  const quizzes = (await backupReadAll(STORE_NAME)).filter(
    r => r && typeof r.id === 'string' && typeof r.raw === 'string'
  );
  const media = (await backupReadAll(MEDIA_STORE))
    .filter(
      r => r && typeof r.id === 'string' && typeof r.data === 'string' && /^data:(image|audio|video)\//.test(r.data)
    )
    .map(r => ({ id: r.id, data: r.data }));
  return { v: 1, app: 'skimquiz', exportedAt: new Date().toISOString(), quizzes, media, local: backupReadLocal() };
}

const backupSummary = data => {
  const q = Array.isArray(data.quizzes) ? data.quizzes.length : 0;
  const m = Array.isArray(data.media) ? data.media.length : 0;
  const hw = (() => {
    try {
      const list = JSON.parse(data.local?.['skimquiz-homework'] || '[]');
      return Array.isArray(list) ? list.length : 0;
    } catch {
      return 0;
    }
  })();
  const runs = Object.keys(data.local || {}).filter(
    key => key.startsWith('skimquiz-hw-done-') || key.startsWith('skimquiz-hw-runs-')
  ).length;
  return [
    `${q} ${q === 1 ? 'quiz' : 'quizzes'}`,
    `${m} ${m === 1 ? 'picture' : 'pictures'}`,
    ...(hw ? [`${hw} homework assignment${hw === 1 ? '' : 's'}`] : []),
    ...(runs ? [`results of ${runs} homework${runs === 1 ? '' : 's'}`] : []),
  ].join(', ');
};

async function exportLibraryBackup() {
  const payload = await collectBackup();
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `skimquiz-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  try {
    localStorage.setItem('skimquiz-backup-at', String(Date.now()));
  } catch {
    /* private mode */
  }
  toast(
    `Backup saved: ${backupSummary(payload)}. It includes your homework teacher keys, so keep the file private.`,
    'success'
  );
}

/* ---------- Backup folder (Chrome and Edge on computers): one file per day, the newest 7 kept ---------- */
const FOLDER_BACKUP_NAME = /^skimquiz-auto-backup-\d{4}-\d{2}-\d{2}\.json$/;

async function writeFolderBackup(folder) {
  const payload = await collectBackup();
  const name = `skimquiz-auto-backup-${new Date().toISOString().slice(0, 10)}.json`;
  const file = await folder.getFileHandle(name, { create: true });
  const writer = await file.createWritable();
  await writer.write(JSON.stringify(payload));
  await writer.close();
  // Only files this feature wrote are ever removed.
  const old = [];
  for await (const [entry, handle] of folder.entries())
    if (handle.kind === 'file' && FOLDER_BACKUP_NAME.test(entry)) old.push(entry);
  old
    .sort()
    .reverse()
    .slice(7)
    .forEach(entry => folder.removeEntry(entry).catch(() => {}));
  localStorage.setItem('skimquiz-backup-at', String(Date.now()));
}

async function chooseBackupFolder() {
  const folder = await window.showDirectoryPicker({ id: 'skimquiz-backup', mode: 'readwrite', startIn: 'documents' });
  await autoBackupStore('readwrite', store => store.put(folder, 'folder'));
  await writeFolderBackup(folder);
  renderAutoBackupRow();
  toast('Automatic backup is on. A backup is saved in your folder after every change.', 'success');
}

async function stopFolderBackup() {
  await autoBackupStore('readwrite', store => store.delete('folder'));
  renderAutoBackupRow();
  toast('Automatic backup is off. Files already in the folder stay there.');
}

async function renderAutoBackupRow() {
  const box = $('#autoBackupRow');
  if (!box) return;
  const last = Number(localStorage.getItem('skimquiz-backup-at')) || 0;
  const when = `<span class="nowrap">${last ? `Last backup: ${escapeHTML(SHORT_DATE_FMT.format(new Date(last)))}.` : 'No backup yet.'}</span>`;
  if (!autoBackupSupported()) {
    box.innerHTML = `<div><strong>Automatic backup</strong><p>This browser can't save files to a folder on its own (only Chrome and Edge on computers can). Use Export backup now and then; the dashboard reminds you every 2 weeks. ${when}</p></div>`;
    return;
  }
  const folder = await autoBackupFolder();
  box.innerHTML = folder
    ? `<div><strong>Automatic backup: on</strong><p>A backup file is saved in this folder after every change (the newest 7 days are kept): <strong translate="no">${escapeHTML(folder.name)}</strong>. It includes your homework teacher keys. ${when}</p></div><div class="actions"><button class="button" type="button" data-autobackup="now">Back up now</button><button class="button" type="button" data-autobackup="stop">Turn off</button></div>`
    : `<div><strong>Automatic backup</strong><p>Pick a folder on this computer once (for example Documents or a USB stick) and a backup is saved there after every change, without asking. Nothing leaves this computer. ${when}</p></div><button class="button" type="button" data-autobackup="choose">Choose folder</button>`;
}

function bindAutoBackupRow() {
  const box = $('#autoBackupRow');
  if (!box || box.dataset.bound) return;
  box.dataset.bound = '1';
  box.addEventListener('click', async event => {
    const action = event.target.closest('[data-autobackup]')?.dataset.autobackup;
    try {
      if (action === 'choose') await chooseBackupFolder();
      else if (action === 'stop') await stopFolderBackup();
      else if (action === 'now') {
        if (await runAutoBackup(true)) toast('Backup saved in your folder.', 'success');
      }
    } catch (error) {
      if (error?.name !== 'AbortError') toast(error.message, 'error');
    }
  });
}

function validBackup(data) {
  return (
    data && typeof data === 'object' && data.app === 'skimquiz' && Number(data.v) === 1 && Array.isArray(data.quizzes)
  );
}

// Merges the carried localStorage entries: lists of homework, shares and leaderboards are joined by id (this device's entry wins);
// a student's own result or practice history is copied only when this device has none for that homework.
function restoreLocal(local) {
  if (!local || typeof local !== 'object') return 0;
  let count = 0;
  const mergeList = (key, idOf) => {
    let incoming = [];
    try {
      incoming = JSON.parse(local[key]);
    } catch {
      return;
    }
    if (!Array.isArray(incoming)) return;
    let mine = [];
    try {
      mine = JSON.parse(localStorage.getItem(key) || '[]');
    } catch {
      mine = [];
    }
    if (!Array.isArray(mine)) mine = [];
    const seen = new Set(mine.map(idOf));
    const added = incoming.filter(item => item && typeof item === 'object' && !seen.has(idOf(item)));
    if (!added.length) return;
    localStorage.setItem(key, JSON.stringify([...mine, ...added].slice(0, 200)));
    count += added.length;
  };
  try {
    for (const [key, value] of Object.entries(local)) {
      if (!backupLocalKeyOk(key) || typeof value !== 'string' || value.length > 2_000_000) continue;
      if (key === 'skimquiz-homework' || key === 'skimquiz-shares' || key === 'skimquiz-classes')
        mergeList(key, item => item.id);
      else if (key === 'skimquiz-boards') mergeList(key, item => item.code);
      else if (localStorage.getItem(key) == null) {
        localStorage.setItem(key, value);
        count += 1;
      }
    }
  } catch {
    /* storage full or private mode */
  }
  return count;
}

// Writes a validated payload into this device. Returns a short summary, or throws.
async function restoreBackup(data) {
  const allowedTypes = new Set(['quiz', 'lesson', 'passage', 'flashcards', 'tickets']);
  const quizzes = data.quizzes
    .slice(0, 500)
    .filter(
      r =>
        r &&
        typeof r.id === 'string' &&
        /^[\w-]{4,80}$/.test(r.id) &&
        typeof r.raw === 'string' &&
        r.raw.length <= 20 * 1024 * 1024
    )
    .map(r => ({
      id: r.id,
      title: String(r.title || 'Untitled').slice(0, 100),
      description: String(r.description || '').slice(0, 220),
      type: allowedTypes.has(r.type) ? r.type : 'quiz',
      questionCount: Math.max(0, Math.min(500, Math.round(Number(r.questionCount) || 0))),
      secondsPerQuestion: Math.max(0, Math.min(180, Math.round(Number(r.secondsPerQuestion) || 0))),
      updatedAt: Number.isFinite(Number(r.updatedAt)) ? Number(r.updatedAt) : Date.now(),
      draft: Boolean(r.draft),
      raw: r.raw,
    }));
  const media = (Array.isArray(data.media) ? data.media : [])
    .slice(0, 2000)
    .filter(m => m && /^m[a-z0-9]{4,20}$/.test(String(m.id)) && typeof m.data === 'string' && validImageData(m.data))
    .map(m => ({ id: m.id, data: m.data, bytes: Math.floor((m.data.length - m.data.indexOf(',') - 1) * 0.75) }));
  await backupPutAll(MEDIA_STORE, media);
  await backupPutAll(STORE_NAME, quizzes);
  // Older backups may hold a `skins` list from the removed custom-skin feature; it is ignored on purpose.
  const local = restoreLocal(data.local);
  await refreshLibrary();
  if (typeof renderPacks === 'function' && state.view === 'packs') renderPacks();
  return `${quizzes.length} ${quizzes.length === 1 ? 'quiz' : 'quizzes'}, ${media.length} images${local ? `, ${local} homework and result entries` : ''}`;
}

async function importLibraryBackup(file) {
  if (!file) return;
  if (file.size > BACKUP_MAX_BYTES) return toast('That backup is over 300 MB.', 'error');
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    return toast('That file is not a SkimQuiz backup.', 'error');
  }
  if (!validBackup(data)) return toast('That file is not a SkimQuiz backup.', 'error');
  if (!data.quizzes.length && !(data.media || []).length && !Object.keys(data.local || {}).length)
    return toast('That backup is empty.', 'error');
  if (!window.confirm(`Restore ${backupSummary(data)}? Quizzes with the same id are replaced; everything else stays.`))
    return;
  try {
    toast(`Restored ${await restoreBackup(data)}.`, 'success');
  } catch (error) {
    toast(error.message || 'Restore failed.', 'error');
  }
}

/* ---------- Move to another device (one-time encrypted link) ---------- */
const moveLink = (id, key, token) => `${location.origin}/#move=${id}.${key}.${token}`;

function loadQrScript() {
  if (window.sqQr) return Promise.resolve(window.sqQr);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/qr.js';
    script.onload = () => (window.sqQr ? resolve(window.sqQr) : reject(new Error('QR code unavailable')));
    script.onerror = () => reject(new Error('QR code unavailable'));
    document.head.append(script);
  });
}

function moveDialog(html) {
  const dialog = $('#moveDialog');
  $('#moveBody').innerHTML = html;
  $('#moveClose').onclick = () => dialog.close();
  if (!dialog.open) dialog.showModal();
  return $('#moveBody');
}

async function sendToDevice() {
  if (!globalThis.crypto?.subtle)
    return toast(
      'Moving to another device needs a secure (https) page. On a plain http Wi-Fi hub use Export backup instead.',
      'error'
    );
  await ensureShare();
  const body = moveDialog('<p>Packing and encrypting your library…</p>');
  try {
    const payload = await collectBackup();
    const { body: bytes, keyText } = await encryptBundle({ md: '', move: payload });
    if (bytes.length > MOVE_MAX_BYTES)
      throw new Error(
        `Your library is ${formatBytes(bytes.length)} after compression, over the 25 MB a link can carry. Use Export backup and copy the file instead.`
      );
    body.innerHTML = `<p>Uploading ${escapeHTML(formatBytes(bytes.length))}…</p>`;
    let response;
    try {
      response = await fetch(`${getApiBase()}/api/share`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: bytes,
      });
    } catch {
      throw new Error(
        'Could not reach the server. Moving to another device needs an internet connection; Export backup works offline.'
      );
    }
    const reply = await response.json().catch(() => ({}));
    if (!response.ok || !reply.id)
      throw new Error(reply.error || `The server refused the upload (${response.status}).`);
    const link = moveLink(reply.id, keyText, reply.token);
    let qr = '';
    try {
      qr = (await loadQrScript())(link);
    } catch {
      /* the link still works */
    }
    body.innerHTML = `<p><strong>Ready: ${escapeHTML(backupSummary(payload))}.</strong></p>
      <p>On the other device, scan this QR code with the camera, or open the link there. It works once: the server copy is deleted as soon as it is restored (and after 30 days if nobody opens it).</p>
      ${qr ? `<div class="qr qr-big" role="img" aria-label="QR code with the one-time link">${qr}</div>` : ''}
      <input class="share-link" type="text" readonly value="${escapeHTML(link)}" aria-label="One-time link">
      <div class="actions"><button class="button button-primary" type="button" id="moveCopy">Copy link</button><button class="button" type="button" id="moveCancel">Cancel this link</button></div>
      <p class="muted small">Anyone with this link can copy your library, including your homework teacher keys. Send it only to yourself.</p>`;
    $('#moveCopy').addEventListener('click', () =>
      navigator.clipboard
        ?.writeText(link)
        .then(() => toast('Link copied.', 'success'))
        .catch(() => toast('Select the link and copy it.', 'error'))
    );
    $('#moveCancel').addEventListener('click', async () => {
      await fetch(`${getApiBase()}/api/share/${reply.id}`, {
        method: 'DELETE',
        headers: { 'x-delete-token': reply.token },
      }).catch(() => {});
      $('#moveDialog').close();
      toast('Link cancelled and the server copy deleted.', 'success');
    });
  } catch (error) {
    body.innerHTML = `<p class="share-error">${escapeHTML(error.message || 'Something went wrong.')}</p>`;
  }
}

async function receiveFromDevice(id, keyText, token) {
  await ensureShare();
  setView('settings');
  const body = moveDialog('<p>Downloading your library…</p>');
  try {
    let response;
    try {
      response = await fetch(`${getApiBase()}/api/share/${id}`);
    } catch {
      throw new Error('Could not reach the server. Connect to the internet and open the link again.');
    }
    if (response.status === 404)
      throw new Error(
        'This link was already used, cancelled, or is older than 30 days. Make a new one on the other device.'
      );
    if (!response.ok) throw new Error('The library could not be downloaded. Try again in a minute.');
    const bundle = await decryptBundle(new Uint8Array(await response.arrayBuffer()), keyText);
    const data = bundle.move;
    if (!validBackup(data)) throw new Error('This link does not hold a SkimQuiz library.');
    body.innerHTML = `<p><strong>${escapeHTML(backupSummary(data))}</strong> from another device (packed ${escapeHTML(DATE_TIME_FMT.format(new Date(data.exportedAt)))}).</p>
      <p>Add them to this device? Quizzes with the same id are replaced; nothing else here is removed.</p>
      <div class="actions"><button class="button button-primary" type="button" id="moveRestore">Add to this device</button><button class="button" type="button" id="moveSkip">Not now</button></div>`;
    $('#moveSkip').addEventListener('click', () => $('#moveDialog').close());
    $('#moveRestore').addEventListener('click', async event => {
      event.target.disabled = true;
      try {
        const summary = await restoreBackup(data);
        // One-time link: the server copy goes as soon as it is safely on this device.
        await fetch(`${getApiBase()}/api/share/${id}`, {
          method: 'DELETE',
          headers: { 'x-delete-token': token },
        }).catch(() => {});
        body.innerHTML = `<p><strong>Done.</strong> Added ${escapeHTML(summary)}. The server copy has been deleted.</p>`;
        if (typeof renderHomework === 'function') renderHomework();
      } catch (error) {
        body.innerHTML = `<p class="share-error">${escapeHTML(error.message || 'Restore failed.')}</p>`;
      }
    });
  } catch (error) {
    body.innerHTML = `<p class="share-error">${escapeHTML(error.message || 'Something went wrong.')}</p>`;
  }
}

/* ---------- Forget this device (Settings) ---------- */
async function forgetThisDevice() {
  if (
    !window.confirm(
      i18nT(
        'Delete every quiz, picture, homework, class list and result stored in this browser? Use "Send to another device" or "Export backup" first if you need them. This cannot be undone.'
      )
    )
  )
    return;
  try {
    state.db?.close();
  } catch {
    /* already closed */
  }
  await new Promise(resolve => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
  await new Promise(resolve => {
    const req = indexedDB.deleteDatabase('skimquiz-device');
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  }); // homework device key
  try {
    Object.keys(localStorage)
      .filter(key => key.startsWith('skimquiz-'))
      .forEach(key => localStorage.removeItem(key));
  } catch {
    /* private mode */
  }
  try {
    sessionStorage.clear();
  } catch {
    /* ignore */
  }
  location.replace(location.pathname);
}
