/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* ---------- Shared quizzes: secret links and the public gallery ----------
   The browser packs the quiz (.md with every picture inlined) as gzip JSON and encrypts it with a new
   AES-GCM key before upload, so the server stores ciphertext only (src/worker.js shareApi, lan-hub.mjs).
   Secret link: /#q=ID.KEY, the key lives only in the link fragment, which browsers never send to the server.
   Public gallery: the gallery entry also holds the key, so anyone browsing (the server owner included) can open it.
   Quizzes stay until the owner deletes them; the delete token is kept in this browser (localStorage `skimquiz-shares`). */

const SHARES_KEY = 'skimquiz-shares';
// Gallery subjects and levels. The slugs are stored on the server (worker.js / lan-hub.mjs accept any short lowercase slug).
const GALLERY_SUBJECTS = [
  ['math', 'Mathematics'],
  ['physics', 'Physics'],
  ['chemistry', 'Chemistry'],
  ['biology', 'Biology'],
  ['geography', 'Geography'],
  ['history', 'History'],
  ['literature', 'Literature & fiction'],
  ['languages', 'Languages'],
  ['computing', 'Computer science'],
  ['economics', 'Economics & business'],
  ['medicine', 'Medicine & health'],
  ['arts', 'Art & music'],
  ['sport', 'Sport'],
  ['general', 'General knowledge'],
  ['other', 'Other'],
];
const GALLERY_LEVELS = [
  ['primary', 'Primary school'],
  ['secondary', 'Secondary school'],
  ['university', 'University'],
  ['exam-prep', 'Exam preparation'],
  ['everyone', 'Everyone'],
];
const subjectName = slug =>
  (GALLERY_SUBJECTS.find(([key]) => key === slug) || GALLERY_SUBJECTS[GALLERY_SUBJECTS.length - 1])[1];
const levelName = slug => GALLERY_LEVELS.find(([key]) => key === slug)?.[1] || '';
const GALLERY_DESC_MAX = 300;
// Languages a quiz can be written in (the gallery's Language filter). The guess below only pre-selects one; the teacher can change it.
const QUIZ_LANGS = [
  ['kk', 'Қазақша'],
  ['ru', 'Русский'],
  ['en', 'English'],
  ['uz', 'Oʻzbekcha'],
  ['ky', 'Кыргызча'],
  ['tr', 'Türkçe'],
  ['de', 'Deutsch'],
  ['fr', 'Français'],
  ['es', 'Español'],
  ['pt', 'Português'],
  ['ar', 'العربية'],
  ['zh', '中文'],
  ['other', 'Other'],
];
function detectQuizLang(raw) {
  const text = String(raw || '')
    .replace(/\]\(data:[^)]*\)/g, ']')
    .slice(0, 20000);
  const count = re => (text.match(re) || []).length;
  if (count(/[әғқңөұүһӘҒҚҢӨҰҮҺ]/g) >= 2) return 'kk';
  const scripts = [
    ['cyr', count(/[а-яёА-ЯЁ]/g)],
    ['lat', count(/[a-zA-Z]/g)],
    ['ar', count(/[\u0600-\u06ff]/g)],
    ['zh', count(/[\u4e00-\u9fff]/g)],
  ].sort((a, b) => b[1] - a[1]);
  const [top, amount] = scripts[0];
  if (!amount) return 'other';
  if (top === 'ar' || top === 'zh') return top;
  if (top === 'cyr') return count(/[ңөү]/g) >= 2 ? 'ky' : 'ru';
  if (count(/[ğışİ]/g) >= 2) return 'tr';
  if (count(/[oOgG][ʻ‘'][a-z]/g) >= 2) return 'uz';
  if (count(/[ñ¿¡]/g) >= 1) return 'es';
  if (count(/[ãõ]/g) >= 2) return 'pt';
  if (count(/[äöüß]/g) >= 2) return 'de';
  if (count(/[éèêàçœ]/g) >= 3) return 'fr';
  return 'en';
}
const quizLangName = code => (QUIZ_LANGS.find(([key]) => key === code) || [code, String(code || '').toUpperCase()])[1];
const SHARE_LIMIT = 25 * 1024 * 1024;
const myShares = () => {
  const list = hwGet(SHARES_KEY, []);
  return Array.isArray(list) ? list : [];
};
const shareLink = (id, key) => `${location.origin}/#q=${id}.${key}`;
const fileSlug = title =>
  String(title || 'quiz')
    .toLowerCase()
    .replace(/[^0-9A-Za-z\u00C0-\uFFFF]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'quiz';

async function gzipBytes(bytes) {
  if (typeof CompressionStream !== 'function') return new Uint8Array([0, ...bytes]);
  const zipped = new Uint8Array(
    await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
  );
  const out = new Uint8Array(zipped.length + 1);
  out[0] = 1;
  out.set(zipped, 1);
  return out;
}
async function gunzipBytes(bytes) {
  if (bytes[0] === 0) return bytes.slice(1);
  if (typeof DecompressionStream !== 'function') throw new Error('This browser is too old to open shared quizzes.');
  return new Uint8Array(
    await new Response(new Blob([bytes.slice(1)]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
  );
}

// Every img:ID picture becomes a data: URL, whatever its size, so the shared quiz is complete on any device.
async function inlineAllMedia(raw) {
  const ids = [...new Set([...raw.matchAll(/\]\(img:(m[a-z0-9]{4,20})\)/g)].map(match => match[1]))];
  let text = raw;
  let missing = 0;
  for (const id of ids) {
    const data = await getMedia(id);
    if (data) text = text.split(`](img:${id})`).join(`](${data})`);
    else missing += 1;
  }
  return { text, missing };
}

async function buildShareBundle(record) {
  const parsed = parseMarkdownQuiz(record.raw);
  const { text, missing } = await inlineAllMedia(record.raw);
  // Custom skins were removed: a shared quiz carries only its text and pictures. Quizzes shared earlier may still have a `skin`
  // field; it is ignored everywhere below.
  return { bundle: { v: 1, md: text }, parsed, missing };
}

const NO_CRYPTO_MESSAGE =
  'Sharing needs a secure (https) page, and browsers turn encryption off on a plain http Wi-Fi hub. Download the .md file and send it instead, or share from the online version.';

async function encryptBundle(bundle) {
  if (!globalThis.crypto?.subtle) throw new Error(NO_CRYPTO_MESSAGE);
  // 128-bit AES-GCM key: 22 characters in the link (older links with a 256-bit, 43-character key still open).
  const keyBytes = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt']);
  const plain = await gzipBytes(new TextEncoder().encode(JSON.stringify(bundle)));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
  const body = new Uint8Array(13 + cipher.length);
  body[0] = 1; // format version
  body.set(iv, 1);
  body.set(cipher, 13);
  return { body, keyText: b64(keyBytes) };
}

async function decryptBundle(bytes, keyText) {
  if (!globalThis.crypto?.subtle)
    throw new Error('Opening a shared quiz needs a secure (https) page. Open the link on the online version.');
  if (bytes[0] !== 1 || bytes.length < 30) throw new Error('This shared quiz is damaged.');
  let plain;
  try {
    const key = await crypto.subtle.importKey('raw', unb64(keyText), 'AES-GCM', false, ['decrypt']);
    plain = new Uint8Array(
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(1, 13) }, key, bytes.slice(13))
    );
  } catch {
    throw new Error('This link is not complete or the key is wrong. Copy the whole link again.');
  }
  const bundle = JSON.parse(new TextDecoder().decode(await gunzipBytes(plain)));
  if (!bundle || typeof bundle.md !== 'string') throw new Error('This shared quiz is damaged.');
  return bundle;
}

// UTF-8 safe base64 for the gallery header (titles can be in any language).
const headerB64 = text => {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  bytes.forEach(b => {
    bin += String.fromCharCode(b);
  });
  return btoa(bin);
};

async function shareQuiz(record, inGallery, listing = {}) {
  const { bundle, parsed, missing } = await buildShareBundle(record);
  const perms = { download: listing.allowDownload !== false, reuse: listing.allowReuse !== false };
  bundle.perms = perms;
  const { body, keyText } = await encryptBundle(bundle);
  if (body.length > SHARE_LIMIT)
    throw new Error(
      `This quiz is ${formatBytes(body.length)}. Shared quizzes can be 25 MB at most: use smaller pictures, sounds or videos.`
    );
  const headers = { 'content-type': 'application/octet-stream' };
  if (inGallery) {
    const pics = (bundle.md.match(/\]\(data:(?:image|audio|video)\//g) || []).length;
    headers['x-share-gallery'] = headerB64(
      JSON.stringify({
        title: parsed.title,
        description: String(listing.description ?? parsed.description ?? '').slice(0, GALLERY_DESC_MAX),
        count: contentCount(parsed),
        lang: listing.lang || detectQuizLang(record.raw),
        key: keyText,
        subject: listing.subject || 'other',
        level: listing.level || '',
        type: parsed.type || 'quiz',
        pics,
        design: parsed.design || '',
        pool: parsed.pickQuestions || 0,
        dl: perms.download,
        reuse: perms.reuse,
      })
    );
  }
  let response;
  try {
    response = await fetch(`${getApiBase()}/api/share`, { method: 'POST', headers, body });
  } catch {
    throw new Error('Could not reach the server. Sharing needs an internet connection.');
  }
  const reply = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(reply.error || `The server refused the upload (${response.status}).`);
  const entry = {
    id: reply.id,
    key: keyText,
    token: reply.token,
    title: parsed.title,
    gallery: Boolean(inGallery),
    at: reply.at || Date.now(),
    quizId: record.id,
  };
  hwSet(SHARES_KEY, [entry, ...myShares()].slice(0, 200));
  return { entry, missing };
}

async function deleteShare(id) {
  const entry = myShares().find(item => item.id === id);
  if (!entry) return;
  const response = await fetch(`${getApiBase()}/api/share/${id}`, {
    method: 'DELETE',
    headers: { 'x-delete-token': entry.token },
  }).catch(() => null);
  if (!response) throw new Error('Could not reach the server.');
  const reply = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(reply.error || 'Could not delete it.');
  hwSet(
    SHARES_KEY,
    myShares().filter(item => item.id !== id)
  );
}

/* ---------- Share dialog (library card "Share") ---------- */
async function openShareDialog(quizId) {
  const record = await getQuizRecord(quizId);
  if (!record) return;
  const dialog = $('#shareDialog');
  const body = $('#shareBody');
  const earlier = myShares().filter(item => item.quizId === quizId);
  body.innerHTML = `<p><strong>${escapeHTML(record.title)}</strong></p>
    <fieldset class="share-choice"><legend class="dialog-group-title">Who can open it</legend>
      <label class="check-row"><input type="radio" name="shareMode" value="link" checked><span><strong>Secret link</strong><br><span class="muted small">Encrypted. Only people with the link can open it. The server cannot read it.</span></span></label>
      <label class="check-row"><input type="radio" name="shareMode" value="gallery"><span><strong>Public gallery</strong><br><span class="muted small">Listed for everyone to find and play. Anyone, including the server owner, can open it.</span></span></label>
    </fieldset>
    <fieldset class="share-choice"><legend class="dialog-group-title">What people can do with it</legend>
      <label class="check-row"><input type="checkbox" id="shareAllowDownload" checked><span><strong>Allow downloading .md / .zip</strong><br><span class="muted small">Let people download your .md file and pictures.</span></span></label>
      <label class="check-row"><input type="checkbox" id="shareAllowReuse" checked><span><strong>Allow saving &amp; reusing freely</strong><br><span class="muted small">Let people save to their library, edit, host live, or use your quiz however they like.</span></span></label>
    </fieldset>
    <div class="share-listing" id="shareListing" hidden>
      <div class="dialog-group-title">How it appears in the gallery</div>
      <div class="builder-meta compact">
        <div><label class="field" for="shareSubject" style="margin-top:0">Subject</label><select id="shareSubject" style="width:100%"><option value="">Choose a subject</option>${GALLERY_SUBJECTS.map(([key, name]) => `<option value="${key}">${name}</option>`).join('')}</select></div>
        <div><label class="field" for="shareLang" style="margin-top:0">Language of the quiz</label><select id="shareLang" style="width:100%">${QUIZ_LANGS.map(([key, name]) => `<option value="${key}"${key === detectQuizLang(record.raw) ? ' selected' : ''}>${escapeHTML(name)}</option>`).join('')}</select></div>
        <div><label class="field" for="shareLevel" style="margin-top:0">Level</label><select id="shareLevel" style="width:100%"><option value="">Any level</option>${GALLERY_LEVELS.map(([key, name]) => `<option value="${key}">${name}</option>`).join('')}</select></div>
      </div>
      <label class="field" for="shareDesc">Description</label>
      <textarea id="shareDesc" rows="3" maxlength="${GALLERY_DESC_MAX}" placeholder="What is it about, who is it for?" data-no-i18n>${escapeHTML(record.description || '')}</textarea>
      <span class="muted small">Up to ${GALLERY_DESC_MAX} characters. Shown with the title, question count, language and date.</span>
    </div>
    <div class="share-expiry-warn" role="alert">
      <strong>The link stops working on ${escapeHTML(SHORT_DATE_FMT.format(new Date(Date.now() + SHARE_DAYS * SHARE_DAY_MS)))}</strong> (30 days from today), and the online copy is deleted. Your quiz stays in your library, so you can share it again any time for a new link. Keep a local .md copy on your device so you can re-upload it anytime.
    </div>
    <div class="actions">
      <button class="button button-primary" id="shareGo" type="button">Share</button>
      <button class="button" id="shareSaveLocal" type="button">Save local .md copy</button>
    </div>
    <div id="shareResult" role="status"></div>
    ${earlier.length ? `<div class="dialog-group"><div class="dialog-group-title">Already shared</div>${earlier.map(shareRowHTML).join('')}</div>` : ''}`;
  bindShareRows(body, () => openShareDialog(quizId));
  body.querySelectorAll('input[name="shareMode"]').forEach(radio =>
    radio.addEventListener('change', () => {
      $('#shareListing').hidden = body.querySelector('input[name="shareMode"]:checked')?.value !== 'gallery';
    })
  );
  $('#shareSaveLocal').addEventListener('click', async () => {
    const btn = $('#shareSaveLocal');
    btn.disabled = true;
    try {
      const { bundle, parsed } = await buildShareBundle(record);
      downloadBlob(new Blob([bundle.md], { type: 'text/markdown;charset=utf-8' }), `${fileSlug(parsed.title)}.md`);
      toast('Local .md copy saved.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
    btn.disabled = false;
  });
  $('#shareGo').addEventListener('click', async () => {
    const button = $('#shareGo');
    const inGallery = body.querySelector('input[name="shareMode"]:checked')?.value === 'gallery';
    const listing = {
      subject: $('#shareSubject').value,
      level: $('#shareLevel').value,
      lang: $('#shareLang').value,
      description: $('#shareDesc').value.replace(/\s+/g, ' ').trim(),
      allowDownload: Boolean($('#shareAllowDownload')?.checked),
      allowReuse: Boolean($('#shareAllowReuse')?.checked),
    };
    if (inGallery && !listing.subject) {
      $('#shareResult').innerHTML = '<p class="share-error">Choose a subject so people can find it.</p>';
      $('#shareSubject').focus();
      return;
    }
    button.disabled = true;
    button.textContent = 'Encrypting and uploading…';
    try {
      const { entry, missing } = await shareQuiz(record, inGallery, listing);
      const link = shareLink(entry.id, entry.key);
      $('#shareResult').innerHTML =
        `<div class="share-done"><p><strong>${inGallery ? 'Shared in the public gallery.' : 'Secret link ready.'}</strong> Works until ${escapeHTML(SHORT_DATE_FMT.format(new Date(shareExpiry(entry.at).ends)))}.${missing ? ` ${missing} picture${missing === 1 ? ' was' : 's were'} not found on this device and are left out.` : ''}</p><input class="share-link" type="text" readonly value="${escapeHTML(link)}" aria-label="Link to the shared quiz"><div class="actions"><button class="button" type="button" data-share-copy="${escapeHTML(link)}" aria-label="Copy link" title="Copy link">${ico('copy', 'ico-s')}</button></div></div>`;
      $('#shareResult [data-share-copy]').addEventListener('click', event =>
        copyText(event.currentTarget.dataset.shareCopy)
      );
      button.textContent = 'Share again';
    } catch (error) {
      $('#shareResult').innerHTML = `<p class="share-error">${escapeHTML(error.message)}</p>`;
      button.textContent = 'Share';
    }
    button.disabled = false;
  });
  $('#shareCancel').onclick = () => dialog.close();
  if (!dialog.open) dialog.showModal();
}

function copyText(text) {
  navigator.clipboard
    ?.writeText(text)
    .then(() => toast('Link copied.', 'success'))
    .catch(() => toast('Could not copy. Select the link and copy it.', 'error'));
}

const SHARE_DAYS = 30;
const SHARE_DAY_MS = 86400e3;
// When a share stops working and how many whole days are left (0 = today).
function shareExpiry(at) {
  const ends = Number(at) + SHARE_DAYS * SHARE_DAY_MS;
  return { ends, left: Math.max(0, Math.ceil((ends - Date.now()) / SHARE_DAY_MS)) };
}
const daysText = n => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);

function shareRowHTML(entry) {
  const { ends, left } = shareExpiry(entry.at);
  const soon = left <= 7;
  return `<div class="share-row${soon ? ' is-expiring' : ''}"><div><strong>${escapeHTML(entry.title)}</strong>
    <span class="muted small"><span>${entry.gallery ? 'Public gallery' : 'Secret link'}</span> · <span>Shared ${escapeHTML(SHORT_DATE_FMT.format(new Date(entry.at)))}</span></span>
    <span class="share-expiry${soon ? ' is-soon' : ''}">${soon ? `${ico('flag', 'ico-s')} ` : ''}Link stops working ${escapeHTML(SHORT_DATE_FMT.format(new Date(ends)))} (${escapeHTML(daysText(left))})${soon ? '. Share it again from your library to get a new link.' : ''}</span></div>
    <div class="share-row-actions"><button class="small-button" type="button" data-share-copy="${escapeHTML(shareLink(entry.id, entry.key))}" aria-label="Copy link" title="Copy link">${ico('copy', 'ico-s')}</button><button class="small-button" type="button" data-share-delete="${escapeHTML(entry.id)}">Delete</button></div></div>`;
}
function bindShareRows(root, after) {
  root
    .querySelectorAll('[data-share-copy]')
    .forEach(button => button.addEventListener('click', () => copyText(button.dataset.shareCopy)));
  root.querySelectorAll('[data-share-delete]').forEach(button =>
    button.addEventListener('click', async () => {
      if (!window.confirm('Delete this shared quiz from the server? The link will stop working for everyone.')) return;
      button.disabled = true;
      try {
        await deleteShare(button.dataset.shareDelete);
        toast('Shared quiz deleted.', 'success');
        after();
      } catch (error) {
        toast(error.message, 'error');
        button.disabled = false;
      }
    })
  );
}

/* ---------- Opening a shared quiz (#q=ID.KEY) ---------- */
async function openSharedQuiz(id, keyText) {
  setView('shared');
  const stage = $('#sharedStage');
  stage.innerHTML = '<div class="panel"><p>Opening the shared quiz…</p></div>';
  try {
    const response = await fetch(`${getApiBase()}/api/share/${id}`);
    if (!response.ok) {
      const reply = await response.json().catch(() => ({}));
      throw new Error(reply.error || 'This shared quiz could not be loaded.');
    }
    const bundle = await decryptBundle(new Uint8Array(await response.arrayBuffer()), keyText);
    const quiz = parseMarkdownQuiz(bundle.md);
    state.sharedOpen = { id, bundle, quiz };
    renderSharedQuiz();
  } catch (error) {
    stage.innerHTML = `<div class="panel"><h1>Shared quiz</h1><p>${escapeHTML(error.message)}</p><div class="actions"><button class="button" type="button" id="sharedToGallery">Open the gallery</button></div></div>`;
    $('#sharedToGallery')?.addEventListener('click', () => setView('gallery'));
  }
}

function renderSharedQuiz() {
  const { bundle, quiz } = state.sharedOpen;
  const pictures = (bundle.md.match(/\]\(data:(?:image|audio|video)\//g) || []).length;
  const allowDownload = bundle.perms ? bundle.perms.download !== false : true;
  const allowReuse = bundle.perms ? bundle.perms.reuse !== false : true;
  const permNote =
    allowDownload && allowReuse
      ? 'Open quiz: free to play, save, edit, and download.'
      : !allowDownload && !allowReuse
        ? 'Play only: the author disabled downloading and saving to library.'
        : allowReuse
          ? `Play now keeps nothing on this device. Saving adds it to your library.`
          : 'Play now keeps nothing on this device. Download is enabled by the author.';
  $('#sharedStage').innerHTML = `<div class="panel shared-card">
    <span class="eyebrow">Shared ${escapeHTML(CONTENT_TYPES[quiz.type]?.label.toLowerCase() || 'quiz')}</span>
    <h1>${escapeHTML(quiz.title)}</h1>
    ${quiz.description ? `<p>${escapeHTML(quiz.description)}</p>` : ''}
    <p class="muted">${escapeHTML(recordUnit({ type: quiz.type, questionCount: contentCount(quiz) }))}${pictures ? ` · ${pictures} picture${pictures === 1 ? '' : 's'}` : ''}</p>
    <div class="share-expiry-warn" role="alert"><strong>Shared links work for 30 days.</strong> Save it to your library or download a local .md copy if you want to keep it permanently.</div>
    <div class="actions">
      <button class="button button-primary" type="button" id="sharedPlay">${ico('play', 'ico-s')} Play now</button>
      ${allowReuse ? '<button class="button" type="button" id="sharedSave">Save to my library</button>' : ''}
    </div>
    ${
      allowDownload
        ? `<div class="dialog-group-title" style="margin-top:12px">Download</div>
    <div class="actions">
      <button class="button" type="button" id="sharedMd">.md file (pictures inside)</button>
      <button class="button" type="button" id="sharedZip">.zip (.md + picture files)</button>
    </div>`
        : ''
    }
    <p class="muted small">${permNote}</p>
  </div>`;
  $('#sharedPlay').addEventListener('click', playSharedQuiz);
  $('#sharedSave')?.addEventListener('click', saveSharedQuiz);
  $('#sharedMd')?.addEventListener('click', () =>
    downloadBlob(new Blob([bundle.md], { type: 'text/markdown;charset=utf-8' }), `${fileSlug(quiz.title)}.md`)
  );
  $('#sharedZip')?.addEventListener('click', () =>
    downloadBlob(sharedZip(bundle, quiz), `${fileSlug(quiz.title)}.zip`)
  );
}

async function playSharedQuiz() {
  const { bundle, quiz } = state.sharedOpen;
  await ensurePlay();
  // Pictures are already inside the .md as data: URLs; parseImageRef keeps them in memory only for this play.
  startLocalQuiz(quiz);
}

async function saveSharedQuiz() {
  const { bundle, quiz } = state.sharedOpen;
  if (bundle.perms && bundle.perms.reuse === false) return;
  const button = $('#sharedSave');
  button.disabled = true;
  try {
    const raw = await absorbInlineImages(bundle.md);
    const parsed = parseMarkdownQuiz(raw);
    await saveQuizRecord({
      id: makeId(),
      title: parsed.title,
      description: parsed.description,
      type: parsed.type,
      questionCount: contentCount(parsed),
      secondsPerQuestion: parsed.secondsPerQuestion ?? 0,
      raw,
      updatedAt: Date.now(),
      draft: false,
    });
    toast('Saved to your library.', 'success');
    button.textContent = 'Saved';
  } catch (error) {
    toast(`Could not save: ${error.message}`, 'error');
    button.disabled = false;
  }
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/* ---------- .zip without a library (stored, not compressed: pictures are already compressed) ---------- */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function makeZip(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const name = enc.encode(file.name);
    const data = file.data;
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint16(8, 0, true);
    local.setUint16(12, 33, true); // 1980-01-01
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, data);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint16(8, 0x0800, true);
    entry.setUint16(14, 33, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, data.length, true);
    entry.setUint32(24, data.length, true);
    entry.setUint16(28, name.length, true);
    entry.setUint32(42, offset, true);
    central.push(new Uint8Array(entry.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((sum, part) => sum + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}
function sharedZip(bundle, quiz) {
  const files = [];
  const seen = new Map();
  const EXT = {
    'image/jpeg': 'jpg',
    'audio/mpeg': 'mp3',
    'audio/mp4': 'm4a',
    'audio/aac': 'aac',
    'audio/ogg': 'ogg',
    'audio/webm': 'weba',
    'audio/wav': 'wav',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'video/ogg': 'ogv',
  };
  const md = bundle.md.replace(
    /!\[([^\]]*)\]\((data:((?:image|audio|video)\/[a-z0-9]+);base64,([A-Za-z0-9+/=]+))\)/g,
    (all, alt, data, type, payload) => {
      if (!seen.has(data)) {
        const folder = type.startsWith('image/')
          ? 'images/picture'
          : type.startsWith('audio/')
            ? 'sounds/sound'
            : 'videos/video';
        const name = `${folder}-${seen.size + 1}.${EXT[type] || type.split('/')[1]}`;
        seen.set(data, name);
        files.push({ name, data: Uint8Array.from(atob(payload), char => char.charCodeAt(0)) });
      }
      return `![${alt}](${seen.get(data)})`;
    }
  );
  const enc = new TextEncoder();
  files.unshift({ name: `${fileSlug(quiz.title)}.md`, data: enc.encode(md) });
  files.push({ name: `${fileSlug(quiz.title)}-with-pictures-inside.md`, data: enc.encode(bundle.md) });
  files.push({
    name: 'README.txt',
    data: enc.encode(
      `${quiz.title}\n\nOpen the "-with-pictures-inside.md" file in SkimQuiz (Make a quiz > Import) to get the quiz with its pictures.\nThe other .md file points to the picture files in the images folder.${bundle.skin ? "\nskin.json is the quiz's custom skin: Settings > Themes > Import skin." : ''}\n`
    ),
  });
  return makeZip(files);
}

/* ---------- Gallery page: search, subject chips, level filter, "Show more" ---------- */
const gallery = {
  q: '',
  subjects: [],
  level: '',
  type: '',
  len: '',
  lang: '',
  open: false,
  sort: 'new',
  panel: false,
  items: [],
  cursor: null,
  token: 0,
};
const TYPE_LABEL = {
  quiz: 'Quiz',
  passage: 'Reading passage',
  lesson: 'Lesson',
  flashcards: 'Flashcards',
  tickets: 'Exam tickets',
};
const GALLERY_LEVEL_SHORT = [
  ['primary', 'Primary'],
  ['secondary', 'Secondary'],
  ['university', 'University'],
  ['exam-prep', 'Exam prep'],
  ['everyone', 'Everyone'],
];
const GALLERY_LENGTH = [
  ['s', 'Up to 10'],
  ['m', '11 to 25'],
  ['l', '26 or more'],
];
const GALLERY_TYPE = [
  ['quiz', 'Quiz'],
  ['flashcards', 'Flashcards'],
  ['tickets', 'Exam tickets'],
  ['passage', 'Reading'],
  ['lesson', 'Lesson'],
  ['exam', 'Exam'],
];
const GALLERY_SORT = [
  ['new', 'Newest'],
  ['most', 'Most questions'],
  ['few', 'Fewest questions'],
];

function galleryItemHTML(item) {
  const facts = [
    `${Number(item.count) || 0} questions`,
    item.pool ? `${Number(item.pool)} random per play` : '',
    item.type && item.type !== 'quiz' ? TYPE_LABEL[item.type] || 'Quiz' : '',
    item.design ? 'Exam' : '',
    item.pics ? (Number(item.pics) === 1 ? '1 picture' : `${Number(item.pics)} pictures`) : '',
    item.lang && item.lang !== 'other' ? quizLangName(item.lang) : '',
    item.at ? SHORT_DATE_FMT.format(new Date(item.at)) : '',
  ]
    .filter(Boolean)
    .map(text => `<span>${escapeHTML(text)}</span>`)
    .join('<span aria-hidden="true">·</span>');
  const access =
    item.dl === false && item.reuse === false
      ? 'Play only'
      : item.dl !== false && item.reuse !== false
        ? 'Can edit & download'
        : '';
  return `<article class="gallery-card">
    <div class="gallery-card-top">
      <button type="button" class="gallery-tag" data-gallery-subject="${escapeHTML(item.subject || 'other')}" title="Show only this subject">${escapeHTML(subjectName(item.subject))}</button>
      ${item.level ? `<span class="gallery-tag is-level">${escapeHTML(levelName(item.level))}</span>` : ''}
    </div>
    <div class="gallery-card-body">
      <h3>${escapeHTML(item.title)}</h3>
      ${item.description ? `<p>${escapeHTML(item.description)}</p>` : ''}
      <div class="gallery-facts">${facts}</div>
      ${access ? `<span class="gallery-access">${escapeHTML(access)}</span>` : ''}
    </div>
    <div class="gallery-card-actions">
      <a class="button button-primary" href="#q=${escapeHTML(item.id)}.${escapeHTML(item.key)}" data-gallery-open>Open</a>
      <button class="icon-button" type="button" data-gallery-report="${escapeHTML(item.id)}" aria-label="Report this quiz" title="Report something wrong or unsuitable">${ico('flag')}</button>
    </div>
  </article>`;
}

const galleryFilterCount = () =>
  gallery.subjects.length +
  ['level', 'type', 'len', 'lang'].filter(key => gallery[key]).length +
  (gallery.open ? 1 : 0);
const galleryHasFilters = () => Boolean(gallery.q) || galleryFilterCount() > 0;

const GALLERY_SHOWN = 240;
const galleryMoreHTML = () =>
  gallery.cursor && gallery.items.length < GALLERY_SHOWN
    ? '<div class="actions gallery-more" style="justify-content:center;margin-top:16px"><button class="button" type="button" id="galleryMore">Show more</button></div>'
    : gallery.cursor
      ? `<p class="muted gallery-more gallery-cap">Showing the first ${GALLERY_SHOWN} quizzes. Search or use Filters to find others.</p>`
      : '';
function galleryListHTML() {
  if (!gallery.items.length)
    return `<p class="muted gallery-empty">${galleryHasFilters() ? 'No quizzes match these filters.' : 'Nothing in the gallery yet. Share a quiz from your library to add one.'}</p>`;
  return `<div class="gallery-grid">${gallery.items.map(galleryItemHTML).join('')}</div>${galleryMoreHTML()}`;
}

async function loadGallery(more) {
  const token = ++gallery.token;
  const params = new URLSearchParams({
    q: gallery.q,
    subject: gallery.subjects.join(','),
    level: gallery.level,
    type: gallery.type,
    len: gallery.len,
    lang: gallery.lang,
    sort: gallery.sort,
  });
  if (gallery.open) params.set('open', '1');
  for (const [key, value] of [...params]) if (!value || (key === 'sort' && value === 'new')) params.delete(key);
  if (more && gallery.cursor) params.set('cursor', gallery.cursor);
  const list = $('#galleryList');
  if (!list) return;
  if (!more) list.innerHTML = '<p class="muted gallery-empty">Loading…</p>';
  try {
    const response = await fetch(`${getApiBase()}/api/gallery?${params}`);
    const reply = await response.json().catch(() => ({}));
    if (token !== gallery.token) return;
    if (!response.ok) throw new Error(reply.error || 'The gallery could not be loaded.');
    const items = (Array.isArray(reply.items) ? reply.items : []).filter(
      item => !more || !gallery.items.some(old => old.id === item.id)
    );
    gallery.cursor = reply.cursor || null;
    // "Show more" adds only the new cards (the ones on screen are not drawn again) and stops at GALLERY_SHOWN cards, so a big
    // gallery never makes this page heavy; past that, search and filters are the way to find a quiz.
    if (more && $('.gallery-grid', list)) {
      const add = items.slice(0, Math.max(0, GALLERY_SHOWN - gallery.items.length));
      gallery.items = [...gallery.items, ...add];
      $('.gallery-grid', list).insertAdjacentHTML('beforeend', add.map(galleryItemHTML).join(''));
      $('.gallery-more', list)?.remove();
      list.insertAdjacentHTML('beforeend', galleryMoreHTML());
    } else {
      gallery.items = items.slice(0, GALLERY_SHOWN);
      list.innerHTML = galleryListHTML();
    }
    $('#galleryMore')?.addEventListener('click', event => {
      event.target.disabled = true;
      loadGallery(true);
    });
  } catch (error) {
    if (token === gallery.token)
      list.innerHTML = `<p class="share-error">${escapeHTML(error.message === 'Failed to fetch' ? 'Could not reach the server. The gallery needs an internet connection.' : error.message)}</p>`;
  }
}

// Anyone can flag a gallery quiz as unsuitable. After reports from a few different networks it is hidden until the owner of
// the server checks it (README: "Moderating the gallery").
async function reportGalleryItem(button) {
  if (
    !window.confirm(
      i18nT(
        'Report this quiz as unsuitable or wrong? After a few reports it is hidden until the server owner checks it.'
      )
    )
  )
    return;
  button.disabled = true;
  try {
    const response = await fetch(`${getApiBase()}/api/gallery/report`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: button.dataset.galleryReport }),
    });
    const reply = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(reply.error || 'Could not send the report.');
    toast(
      reply.hidden ? 'Thank you. This quiz is now hidden until it is checked.' : 'Thank you for the report.',
      'success'
    );
    button.textContent = 'Reported';
    if (reply.hidden) loadGallery(false);
  } catch (error) {
    toast(error.message, 'error');
    button.disabled = false;
  }
}

const galleryPills = (key, options) =>
  options
    .map(
      ([value, name]) =>
        `<button type="button" class="filter-pill" data-gf-one="${key}" data-value="${value}" aria-pressed="${gallery[key] === value}">${escapeHTML(name)}</button>`
    )
    .join('');

function galleryPanelHTML() {
  const langs = QUIZ_LANGS.filter(([key]) => key !== 'other');
  return `<div class="gallery-panel-head"><strong>Filters</strong><button type="button" class="icon-button" id="galleryPanelClose" aria-label="Close filters">${ico('x')}</button></div>
    <div class="gallery-panel-grid">
      <div class="filter-col"><fieldset class="filter-group filter-subjects"><legend>Subject</legend>
        <div class="filter-checks">${GALLERY_SUBJECTS.map(([key, name]) => `<label class="filter-check"><input type="checkbox" data-gf-subject="${key}"${gallery.subjects.includes(key) ? ' checked' : ''}>${escapeHTML(name)}</label>`).join('')}</div>
      </fieldset></div>
      <div class="filter-col">
        <fieldset class="filter-group"><legend>Level</legend><div class="filter-pills">${galleryPills('level', GALLERY_LEVEL_SHORT)}</div></fieldset>
        <fieldset class="filter-group"><legend>Length</legend><div class="filter-pills">${galleryPills('len', GALLERY_LENGTH)}</div></fieldset>
      </div>
      <div class="filter-col">
        <fieldset class="filter-group"><legend>Type</legend><div class="filter-pills">${galleryPills('type', GALLERY_TYPE)}</div></fieldset>
        <div class="filter-group"><label class="filter-legend" for="galleryLang">Language</label>
          <select id="galleryLang"><option value="">Any language</option>${langs.map(([code, name]) => `<option value="${code}"${gallery.lang === code ? ' selected' : ''}>${escapeHTML(name)}</option>`).join('')}</select></div>
        <label class="filter-check filter-open"><input type="checkbox" id="galleryOpenOnly"${gallery.open ? ' checked' : ''}>Only quizzes I can edit and download</label>
      </div>
    </div>
    <div class="gallery-panel-foot">
      <button type="button" class="link-button" data-gf-clear>Clear all</button>
      <button type="button" class="button button-primary" id="galleryShow">Show results</button>
    </div>`;
}

function galleryActiveChips() {
  const chips = [
    ...gallery.subjects.map(key => ['subjects', key, subjectName(key)]),
    ...[
      ['level', GALLERY_LEVEL_SHORT],
      ['len', GALLERY_LENGTH],
      ['type', GALLERY_TYPE],
    ]
      .filter(([key]) => gallery[key])
      .map(([key, list]) => [
        key,
        gallery[key],
        (list.find(([value]) => value === gallery[key]) || [0, gallery[key]])[1],
      ]),
    ...(gallery.lang ? [['lang', gallery.lang, quizLangName(gallery.lang)]] : []),
    ...(gallery.open ? [['open', '1', 'Can edit & download']] : []),
  ];
  if (!chips.length) return '';
  return (
    chips
      .map(
        ([key, value, name]) =>
          `<button type="button" class="filter-chip" data-gf-remove="${key}" data-value="${escapeHTML(value)}" aria-label="${escapeHTML(i18nT('Remove filter'))}: ${escapeHTML(name)}">${escapeHTML(name)}${ico('x', 'ico-s')}</button>`
      )
      .join('') + '<button type="button" class="link-button" data-gf-clear>Clear all</button>'
  );
}

// Updates the filter button, its count, the chips and the panel's controls after any change, without rebuilding the page.
function syncGalleryFilters() {
  const count = galleryFilterCount();
  const button = $('#galleryFilterBtn');
  if (!button) return;
  button.classList.toggle('has-filters', count > 0);
  button.setAttribute('aria-expanded', String(gallery.panel));
  $('#galleryFilterCount').textContent = count ? String(count) : '';
  $('#galleryFilterCount').hidden = !count;
  $('#galleryPanel').hidden = !gallery.panel;
  $('#galleryChips').innerHTML = galleryActiveChips();
  $$('#galleryPanel [data-gf-subject]').forEach(box => {
    box.checked = gallery.subjects.includes(box.dataset.gfSubject);
  });
  $$('#galleryPanel [data-gf-one]').forEach(pill =>
    pill.setAttribute('aria-pressed', String(gallery[pill.dataset.gfOne] === pill.dataset.value))
  );
  $('#galleryLang').value = gallery.lang;
  $('#galleryOpenOnly').checked = gallery.open;
}

let galleryReloadTimer = 0;
function galleryChanged() {
  syncGalleryFilters();
  clearTimeout(galleryReloadTimer);
  galleryReloadTimer = setTimeout(() => loadGallery(false), 200);
}

function setGalleryPanel(open) {
  gallery.panel = open;
  syncGalleryFilters();
  if (open) $('#galleryPanel input, #galleryPanel button')?.focus();
}

function renderGallery() {
  const stage = $('#galleryStage');
  if (!stage) return;
  const mine = myShares();
  stage.innerHTML = `<div class="gallery-bar">
      <form class="gallery-search" id="gallerySearch" role="search">
        <label class="gallery-search-box">${ico('search')}<span class="sr-only">Search the gallery</span><input id="galleryQ" type="search" placeholder="Search by topic, e.g. fractions" value="${escapeHTML(gallery.q)}" enterkeyhint="search"></label>
        <button type="button" class="gallery-filter-btn" id="galleryFilterBtn" aria-expanded="false" aria-controls="galleryPanel">${ico('filter')}<span>Filters</span><span class="filter-count" id="galleryFilterCount" hidden></span></button>
        <label class="gallery-sort"><span>Sort</span><select id="gallerySort">${GALLERY_SORT.map(([value, name]) => `<option value="${value}"${gallery.sort === value ? ' selected' : ''}>${escapeHTML(name)}</option>`).join('')}</select></label>
      </form>
      <section class="gallery-panel" id="galleryPanel" aria-label="Filters" hidden>${galleryPanelHTML()}</section>
    </div>
    <div class="gallery-chips" id="galleryChips" aria-live="polite"></div>
    <div id="galleryList" class="gallery-list" aria-live="polite"></div>
    ${mine.length ? `<section class="gallery-mine"><h2 class="section-title">Shared from this device</h2>${mine.map(shareRowHTML).join('')}</section>` : ''}`;
  bindShareRows(stage.querySelector('.gallery-mine') || document.createElement('div'), renderGallery);
  const search = $('#galleryQ');
  $('#gallerySearch').addEventListener('submit', event => {
    event.preventDefault();
    gallery.q = search.value.trim();
    search.blur();
    loadGallery(false);
  });
  // Clearing the search box with its own x button shows everything again.
  search.addEventListener('search', () => {
    if (!search.value && gallery.q) {
      gallery.q = '';
      loadGallery(false);
    }
  });
  $('#galleryFilterBtn').addEventListener('click', () => setGalleryPanel(!gallery.panel));
  $('#gallerySort').addEventListener('change', event => {
    gallery.sort = event.target.value;
    loadGallery(false);
  });
  $('#galleryShow').addEventListener('click', () => {
    setGalleryPanel(false);
    $('#galleryFilterBtn').focus();
  });
  $('#galleryPanelClose').addEventListener('click', () => {
    setGalleryPanel(false);
    $('#galleryFilterBtn').focus();
  });
  // One listener for every card, including cards added later by "Show more".
  $('#galleryList').addEventListener('click', event => {
    const tag = event.target.closest('[data-gallery-subject]');
    if (tag) {
      gallery.subjects = [tag.dataset.gallerySubject];
      syncGalleryFilters();
      loadGallery(false);
      return;
    }
    const report = event.target.closest('[data-gallery-report]');
    if (report && !report.disabled) reportGalleryItem(report);
  });
  const panel = $('#galleryPanel');
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      setGalleryPanel(false);
      $('#galleryFilterBtn').focus();
    }
  });
  panel.addEventListener('change', event => {
    const box = event.target;
    if (box.dataset.gfSubject)
      gallery.subjects = box.checked
        ? [...new Set([...gallery.subjects, box.dataset.gfSubject])]
        : gallery.subjects.filter(key => key !== box.dataset.gfSubject);
    else if (box.id === 'galleryLang') gallery.lang = box.value;
    else if (box.id === 'galleryOpenOnly') gallery.open = box.checked;
    else return;
    galleryChanged();
  });
  if (!stage.dataset.filtersBound) stage.addEventListener('click', galleryStageClick);
  stage.dataset.filtersBound = '1';
  if (!gallery.outsideBound) {
    gallery.outsideBound = true;
    // A click anywhere outside the open panel closes it.
    document.addEventListener('pointerdown', event => {
      if (gallery.panel && !event.target.closest('#galleryPanel, #galleryFilterBtn')) setGalleryPanel(false);
    });
  }
  syncGalleryFilters();
  loadGallery(false);
}

// One click handler on the gallery page for filter pills, chips and Clear all (bound once; the page is re-rendered often).
function galleryStageClick(event) {
  {
    const pill = event.target.closest('[data-gf-one]');
    if (pill) {
      const key = pill.dataset.gfOne;
      gallery[key] = gallery[key] === pill.dataset.value ? '' : pill.dataset.value;
      galleryChanged();
      return;
    }
    const chip = event.target.closest('[data-gf-remove]');
    if (chip) {
      const key = chip.dataset.gfRemove;
      if (key === 'subjects') gallery.subjects = gallery.subjects.filter(value => value !== chip.dataset.value);
      else if (key === 'open') gallery.open = false;
      else gallery[key] = '';
      galleryChanged();
      return;
    }
    if (event.target.closest('[data-gf-clear]')) {
      Object.assign(gallery, { subjects: [], level: '', type: '', len: '', lang: '', open: false });
      galleryChanged();
    }
  }
}

// Opens #q= links from the gallery and from pasted links without a full reload.
function openShareHash() {
  const match = location.hash.match(/^#q=([a-z2-9]{9})\.([\w-]{22}|[\w-]{43})$/);
  if (!match) return false;
  history.replaceState(null, '', location.pathname);
  openSharedQuiz(match[1], match[2]);
  return true;
}
