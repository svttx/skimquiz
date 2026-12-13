/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* ---------- Question images ----------
   Images stay in this browser (IndexedDB store "media"). Nothing is ever uploaded to a server or CDN.
   A quiz refers to an image as ![alt](img:ID). A downloaded .md carries every image of 500 KB or less inline as a data: URI,
   so the file is self-contained; a bigger image stays on this device and is left out of the file.
   Photos are compressed when they are added (see prepareImage).
   Quiz size = text + every distinct image. How a live room delivers pictures depends on it (see quizSizeInfo):
     500 KB or less  -> relayed through the hub in small encrypted chunks (as before)
     over 500 KB     -> players choose to download the whole set straight from the host (WebRTC, peer to peer; the hub only passes the handshake)
     over 100 MB     -> blocked: cannot be saved, hosted or downloaded */
const MEDIA_EMBED_LIMIT = 500 * 1024; // bytes: largest image written into a .md
const QUIZ_RELAY_LIMIT = 500 * 1024; // bytes: a quiz up to this size (text + images) is relayed; bigger ones go peer to peer
const QUIZ_MAX_BYTES = 100 * 1024 * 1024; // bytes: a quiz over this size is blocked
const MEDIA_SKIP_COMPRESS = 64 * 1024; // bytes: images this small are kept as they are
const MEDIA_KEEP_LIMIT = 2 * 1024 * 1024; // bytes: largest image kept on this device
const MEDIA_PICK_LIMIT = 12 * 1024 * 1024; // bytes: largest file the picker accepts before shrinking it
const MEDIA_MAX_SIDE = 1280; // px: longest side after shrinking
const MEDIA_ID = /^m[a-z0-9]{4,20}$/;
const MEDIA_DATA =
  /^data:(image\/(png|jpeg|webp|gif)|audio\/(mpeg|mp4|ogg|webm|wav|aac)|video\/(mp4|webm|ogg));base64,[A-Za-z0-9+/]+={0,2}$/;
const MEDIA_PREFIX =
  /^data:(image\/(png|jpeg|webp|gif)|audio\/(mpeg|mp4|ogg|webm|wav|aac)|video\/(mp4|webm|ogg));base64,/;
const MEDIA_IN_TEXT = /\]\((data:(?:image|audio|video)\/[^)\s]+)\)/g; // a picture, sound or video carried inside a quiz file
const MEDIA_AV_LIMIT = 15 * 1024 * 1024; // bytes: largest sound or video (a shared quiz or homework is 25 MB at most, and the file grows by a third when encoded)
const mediaKindOf = data => (/^data:audio\//.test(data) ? 'audio' : /^data:video\//.test(data) ? 'video' : 'image');
const mediaKinds = new Map(); // id -> 'image' | 'audio' | 'video'
// Memory: a picture is held as a data: URI (base64 text, about 1.4x the file) only until it has a blob: URL. Once it has one, the
// text is dropped if the picture can be read again (saved in IndexedDB) or is a live picture nobody re-reads (mediaStored).
const mediaCache = new Map(); // id -> data: URI, short-lived
const mediaUrls = new Map(); // id -> blob: URL (so a re-render does not decode a big string again)
const mediaSize = new Map(); // id -> bytes, kept after the data: URI is dropped
const mediaStored = new Set(); // ids whose data: URI may be dropped

const dataBytes = data => {
  const body = data.length - data.indexOf(',') - 1;
  return Math.floor((body * 3) / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
};
// A picture (2 MB at most unless a smaller limit is asked for), or a sound or video (15 MB at most).
const validImageData = (data, maxBytes) => {
  if (typeof data !== 'string') return false;
  const limit = maxBytes || (/^data:(audio|video)\//.test(data) ? MEDIA_AV_LIMIT : MEDIA_KEEP_LIMIT);
  return data.length <= Math.ceil((limit * 4) / 3) + 40 && MEDIA_DATA.test(data);
};
const formatBytes = bytes =>
  bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const mediaNote = bytes =>
  `${formatBytes(bytes)} · ${bytes <= MEDIA_EMBED_LIMIT ? 'saved in the .md' : 'stays on this device only (over 500 KB, not written into the .md; shared links and homework still carry it)'}`;

// Short, stable id from the image bytes (a plain hash: WebCrypto is unavailable on http, and this is not a security feature).
function mediaId(data) {
  let a = 0x811c9dc5;
  let b = (0x01000193 ^ data.length) >>> 0;
  for (let i = 0; i < data.length; i += 1) {
    const c = data.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619) >>> 0;
    b = Math.imul(b + c, 2246822519) >>> 0;
    b ^= b >>> 13;
  }
  return `m${a.toString(36)}${(b >>> 0).toString(36)}`;
}

function dataToBlob(data) {
  const mime = data.slice(5, data.indexOf(';'));
  const binary = atob(data.slice(data.indexOf(',') + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function rememberMedia(id, data) {
  if (mediaCache.get(id) === data) return;
  const url = mediaUrls.get(id);
  if (url) {
    if (mediaSize.get(id) === dataBytes(data)) return; // same picture, already shown from its blob: URL
    URL.revokeObjectURL(url);
    mediaUrls.delete(id);
  }
  mediaCache.set(id, data);
  mediaSize.set(id, dataBytes(data));
  mediaKinds.set(id, mediaKindOf(data));
}

function dropMedia(id) {
  mediaCache.delete(id);
  mediaSize.delete(id);
  mediaStored.delete(id);
  const url = mediaUrls.get(id);
  if (url) URL.revokeObjectURL(url);
  mediaUrls.delete(id);
}

// Revokes blob: URLs for stored pictures that have left the DOM so decoded image bitmaps are freed; hydrateMedia reloads them if needed.
function releaseIdleMedia() {
  if (!mediaUrls.size) return;
  const active = new Set($$('[data-media]').map(el => el.dataset.media));
  for (const [id, url] of mediaUrls) {
    if (!active.has(id) && mediaStored.has(id) && !id.includes(':')) {
      URL.revokeObjectURL(url);
      mediaUrls.delete(id);
    }
  }
}

function mediaURL(id) {
  if (mediaUrls.has(id)) return mediaUrls.get(id);
  const data = mediaCache.get(id);
  if (!data) return '';
  const url = URL.createObjectURL(dataToBlob(data));
  mediaUrls.set(id, url);
  if (mediaStored.has(id)) mediaCache.delete(id); // the blob now holds the bytes; keep the base64 text out of memory
  return url;
}

/* ---------- IndexedDB "media" store ---------- */
function idbRun(storeName, mode, operation) {
  return new Promise((resolve, reject) => {
    if (!state.db) return reject(new Error('Local database is not ready.'));
    try {
      const transaction = state.db.transaction(storeName, mode);
      const request = operation(transaction.objectStore(storeName));
      transaction.oncomplete = () => resolve(request?.result);
      transaction.onerror = () => reject(transaction.error || new Error('Local storage operation failed.'));
      transaction.onabort = () => reject(transaction.error || new Error('Local storage operation was cancelled.'));
    } catch (error) {
      reject(error);
    }
  });
}

async function saveMedia(data, id = mediaId(data)) {
  if (!validImageData(data))
    throw new Error(
      'That is not a PNG, JPEG, WebP or GIF image of 2 MB or less, or a sound or video of 15 MB or less.'
    );
  try {
    await idbRun(MEDIA_STORE, 'readwrite', store => store.put({ id, data, bytes: dataBytes(data) }));
  } catch (error) {
    throw new Error(
      error?.name === 'QuotaExceededError'
        ? 'This browser is out of storage space for pictures, sounds and videos.'
        : `Could not save it: ${error.message}`
    );
  }
  mediaStored.add(id);
  rememberMedia(id, data);
  return id;
}

// Returns the data: URI. Reading from IndexedDB does not keep the text around unless `keep` is set (hydrateMedia does, to make a blob: URL).
async function getMedia(id, keep = false) {
  if (mediaCache.has(id)) return mediaCache.get(id);
  if (!state.db || id.includes(':')) return null; // live:ID pictures are never in IndexedDB
  try {
    const record = await idbRun(MEDIA_STORE, 'readonly', store => store.get(id));
    if (record && MEDIA_PREFIX.test(record.data || '')) {
      mediaStored.add(id);
      mediaSize.set(id, dataBytes(record.data));
      mediaKinds.set(id, mediaKindOf(record.data));
      if (keep) rememberMedia(id, record.data);
      return record.data;
    }
  } catch {
    /* treated as not found */
  }
  return null;
}

// Removes stored images no saved quiz (and no open editor) refers to any more.
async function pruneMedia() {
  if (!state.db) return;
  const used = new Set();
  const scan = text => {
    for (const match of String(text || '').matchAll(/\]\(img:(m[a-z0-9]{4,20})\)/g)) used.add(match[1]);
  };
  try {
    await dbTransaction('readonly', store => {
      const request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        scan(cursor.value?.raw);
        cursor.continue();
      };
      return request;
    });
  } catch {
    return;
  }
  scan($('#markdownInput')?.value);
  (state.builder?.questions || []).forEach(question => {
    if (question.image) used.add(question.image.id);
  });
  try {
    await idbRun(MEDIA_STORE, 'readwrite', store => {
      const request = store.openKeyCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (!used.has(cursor.key)) {
          dropMedia(cursor.key);
          store.delete(cursor.key);
        }
        cursor.continue();
      };
      return request;
    });
  } catch {
    /* leftovers are harmless */
  }
}

/* ---------- Reading an image file ---------- */
const readDataURL = blob =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read that file.'));
    reader.readAsDataURL(blob);
  });

const loadPicture = file =>
  new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const picture = new Image();
    picture.onload = () => {
      URL.revokeObjectURL(url);
      resolve(picture);
    };
    picture.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read that image.'));
    };
    picture.src = url;
  });

// Returns a data: URI. Photos are compressed: scaled to 1280 px at most and re-encoded (WebP, or JPEG where WebP is
// unavailable) at the best quality that fits in 500 KB. The smaller of the original and the re-encoded copy is kept.
// Images of 64 KB or less are kept as they are. An animated GIF is kept as it is (2 MB at most) so it keeps animating;
// a bigger GIF is turned into a still picture.
// Sounds and videos are kept as they are (no re-encoding in the browser), 15 MB at most.
const AV_TYPES = {
  'audio/mpeg': 'audio/mpeg',
  'audio/mp3': 'audio/mpeg',
  'audio/mp4': 'audio/mp4',
  'audio/x-m4a': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'audio/aac': 'audio/aac',
  'audio/ogg': 'audio/ogg',
  'audio/webm': 'audio/webm',
  'audio/wav': 'audio/wav',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'video/mp4': 'video/mp4',
  'video/webm': 'video/webm',
  'video/ogg': 'video/ogg',
  'video/quicktime': '',
};
const AV_EXT = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  weba: 'audio/webm',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
};
function avType(file) {
  const declared = String(file.type || '')
    .toLowerCase()
    .split(';')[0];
  if (declared in AV_TYPES) return AV_TYPES[declared];
  return (
    AV_EXT[
      String(file.name || '')
        .toLowerCase()
        .split('.')
        .pop()
    ] || ''
  );
}
async function prepareSound(file) {
  const type = avType(file);
  if (String(file.type).toLowerCase() === 'video/quicktime')
    throw new Error('iPhone .mov videos cannot be played on every device. Save or share it as MP4 first.');
  if (!type) throw new Error('Choose an MP3, M4A, OGG, WAV or WebM sound, or an MP4 or WebM video.');
  if (file.size > MEDIA_AV_LIMIT)
    throw new Error(
      `That file is ${formatBytes(file.size)}. Sounds and videos can be 15 MB at most: trim it or lower its quality first.`
    );
  const data = (await readDataURL(file)).replace(/^data:[^;,]*(;[^;,]*)*;base64,/, `data:${type};base64,`);
  if (!validImageData(data)) throw new Error('Could not read that file.');
  return data;
}
async function prepareImage(file) {
  if (avType(file) || /^(audio|video)\//i.test(file.type)) return prepareSound(file);
  if (!/^image\/(png|jpe?g|webp|gif)$/i.test(file.type))
    throw new Error('Choose a PNG, JPEG, WebP or GIF picture, a sound or a video.');
  if (file.size > MEDIA_PICK_LIMIT) throw new Error('That image is over 12 MB. Pick a smaller one.');
  const original = (await readDataURL(file)).replace(/^data:image\/jpg;/, 'data:image/jpeg;');
  const keepOriginal = file.size <= MEDIA_EMBED_LIMIT && validImageData(original, MEDIA_EMBED_LIMIT);
  if (/^image\/gif$/i.test(file.type) && validImageData(original)) return original;
  if (keepOriginal && file.size <= MEDIA_SKIP_COMPRESS) return original;
  const picture = await loadPicture(file);
  let side = MEDIA_MAX_SIDE;
  let best = '';
  for (let round = 0; round < 4; round += 1) {
    const scale = Math.min(1, side / Math.max(picture.naturalWidth, picture.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(picture.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(picture.naturalHeight * scale));
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff'; // transparency becomes white
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(picture, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.8, 0.68, 0.54, 0.4]) {
      let data = canvas.toDataURL('image/webp', quality);
      if (!data.startsWith('data:image/webp')) data = canvas.toDataURL('image/jpeg', quality);
      if (!best || data.length < best.length) best = data;
      if (dataBytes(data) <= MEDIA_EMBED_LIMIT) return keepOriginal && original.length <= data.length ? original : data;
    }
    side = Math.round(side * 0.7);
  }
  if (best && validImageData(best)) return best;
  throw new Error('Could not shrink that image enough. Try a smaller one.');
}

/* ---------- Quiz size ---------- */
// Text plus every distinct image (inline data: URIs and stored img:ID images). tier: relay | p2p | blocked.
async function quizSizeInfo(raw) {
  const text = String(raw || '');
  const sizes = new Map();
  const missing = new Set();
  for (const match of text.matchAll(MEDIA_IN_TEXT)) sizes.set(mediaId(match[1]), dataBytes(match[1]));
  for (const match of text.matchAll(/\]\(img:(m[a-z0-9]{4,20})\)/g)) {
    const id = match[1];
    if (sizes.has(id) || missing.has(id)) continue;
    if (mediaSize.has(id)) {
      sizes.set(id, mediaSize.get(id));
      continue;
    }
    const data = await getMedia(id);
    if (data) sizes.set(id, dataBytes(data));
    else missing.add(id);
  }
  const textBytes = new TextEncoder().encode(text.replace(MEDIA_IN_TEXT, '](img)')).length;
  const imageBytes = [...sizes.values()].reduce((sum, bytes) => sum + bytes, 0);
  const total = textBytes + imageBytes;
  return {
    textBytes,
    imageBytes,
    images: sizes.size,
    missing: missing.size,
    total,
    tier: total > QUIZ_MAX_BYTES ? 'blocked' : total > QUIZ_RELAY_LIMIT ? 'p2p' : 'relay',
  };
}

const quizBlockedMessage = size =>
  `This quiz is ${formatBytes(size.total)}. Quizzes over 100 MB cannot be saved, hosted or downloaded. Remove some pictures.`;

/* ---------- Markdown <-> images ---------- */
// Reads the target of an ![alt](...) line. img:ID is a stored image; a data: URI is an image carried inside the file.
function parseImageRef(alt, src, number) {
  const clean = String(alt)
    .replace(/[[\]\r\n]+/g, ' ')
    .trim()
    .slice(0, 120);
  if (src.startsWith('img:') && MEDIA_ID.test(src.slice(4))) return { id: src.slice(4), alt: clean };
  if (/^data:(image|audio|video)\//.test(src)) {
    if (!validImageData(src))
      throw new Error(
        `Question ${number}: the embedded file must be a PNG, JPEG, WebP or GIF picture of 2 MB or less, or an MP3, M4A, OGG, WAV or WebM sound or an MP4 or WebM video of 15 MB or less.`
      );
    const id = mediaId(src);
    rememberMedia(id, src);
    return { id, alt: clean, data: src };
  }
  throw new Error(
    `Question ${number}: pictures must be added from this device (use the image button). Web links are not supported.`
  );
}

// Moves data: URIs found in imported or pasted text into the media store and leaves short img:ID references behind.
async function absorbInlineImages(text) {
  if (!/data:(image|audio|video)\//.test(text)) return text;
  const found = new Map();
  const out = text.replace(/!\[([^\]]*)\]\((data:(?:image|audio|video)\/[^)\s]+)\)/g, (all, alt, data) => {
    if (!validImageData(data)) return all;
    const id = mediaId(data);
    found.set(id, data);
    return `![${alt}](img:${id})`;
  });
  for (const [id, data] of found) await saveMedia(data, id);
  return out;
}

// Writes every image of 500 KB or less into the text as a data: URI; bigger or missing ones keep their img:ID reference.
async function inlineMedia(text) {
  const ids = [...new Set([...text.matchAll(/\]\(img:(m[a-z0-9]{4,20})\)/g)].map(match => match[1]))];
  const data = {};
  let embedded = 0;
  let local = 0;
  for (const id of ids) {
    const found = await getMedia(id);
    if (found && dataBytes(found) <= MEDIA_EMBED_LIMIT) {
      data[id] = found;
      embedded += 1;
    } else if (found) local += 1;
  }
  return {
    text: text.replace(/\]\(img:(m[a-z0-9]{4,20})\)/g, (all, id) => (data[id] ? `](${data[id]})` : all)),
    embedded,
    local,
  };
}

async function exportMarkdown(source, fileName) {
  let result;
  try {
    const size = await quizSizeInfo(source);
    if (size.tier === 'blocked') {
      toast(quizBlockedMessage(size), 'error');
      return;
    }
    result = await inlineMedia(source);
  } catch (error) {
    toast(`Could not read the images: ${error.message}`, 'error');
    return;
  }
  const url = URL.createObjectURL(new Blob([result.text], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  const plural = count => `${count} image${count === 1 ? '' : 's'}`;
  toast(
    `Markdown file downloaded.${result.embedded ? ` ${plural(result.embedded)} included.` : ''}${result.local ? ` ${plural(result.local)} over 500 KB stay on this device only.` : ''}`,
    result.local ? '' : 'success'
  );
}

/* ---------- Showing images ---------- */
// The <img> gets its source from hydrateMedia(), so a re-render never has to carry a big string in the markup.
function mediaHTML(image, missing = 'Image not available on this device.') {
  if (!image) return '';
  return `<figure class="q-media"><img data-media="${escapeHTML(image.id)}" data-missing="${escapeHTML(missing)}" alt="${escapeHTML(image.alt || '')}" decoding="async"><figcaption class="q-media-msg"></figcaption></figure>`;
}

async function hydrateMedia(root = document) {
  if (!root) return;
  for (const img of $$('img[data-media]', root)) {
    if (img.getAttribute('src')) continue;
    const id = img.dataset.media;
    const figure = img.closest('.q-media');
    if (!mediaUrls.has(id)) await getMedia(id, true);
    const url = mediaURL(id);
    if (url && (mediaKinds.get(id) === 'audio' || mediaKinds.get(id) === 'video')) {
      // A sound or video: the same place shows a player with its own controls (never plays by itself).
      const kind = mediaKinds.get(id);
      const player = document.createElement(kind);
      player.controls = true;
      player.preload = 'metadata';
      player.dataset.media = id;
      player.className = `q-${kind}`;
      if (kind === 'video') player.playsInline = true;
      if (img.alt) player.setAttribute('aria-label', img.alt);
      player.src = url;
      img.replaceWith(player);
      figure?.classList.remove('is-missing');
      figure?.classList.add(`is-${kind}`);
    } else if (url) {
      img.src = url;
      figure?.classList.remove('is-missing');
    } else if (figure) {
      figure.classList.add('is-missing');
      const message = $('.q-media-msg', figure);
      if (message) message.textContent = img.dataset.missing || '';
    }
  }
  for (const note of $$('[data-media-note]', root)) {
    const id = note.dataset.mediaNote;
    let bytes = mediaSize.get(id);
    if (bytes == null) {
      const data = await getMedia(id);
      bytes = data ? dataBytes(data) : null;
    }
    note.textContent = bytes != null ? mediaNote(bytes) : 'Not found on this device.';
  }
}
