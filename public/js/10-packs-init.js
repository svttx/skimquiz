/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

// Theme and animation packs: plain .css files kept on the server. A pack is fetched only when picked and its copy is deleted on Default/Off.
// Picking happens on the "packs" page (grid of cards with a .png preview each), opened from one button in Settings.
const PACK_DEFAULTS = {
  theme: {
    name: '',
    label: 'Default',
    note: 'Black and white, system font. Downloads nothing.',
    preview: '/packs/previews/default.png',
  },
  motion: { name: '', label: 'Off', note: 'No animations. Downloads nothing.', preview: '/packs/previews/off.png' },
};
const BUNDLED = [
  {
    kind: 'theme',
    name: 'Classic',
    file: '/packs/classic.css',
    preview: '/packs/previews/classic.png',
    note: 'Previous default black and white skin with the Manrope font.',
  },
  {
    kind: 'theme',
    name: 'Playful',
    file: '/packs/playful.css',
    preview: '/packs/previews/playful.png',
    note: 'Bold purple bar, chunky 3D buttons and colour-filled quiz tiles.',
  },
  {
    kind: 'theme',
    name: 'Midnight',
    file: '/packs/midnight.css',
    preview: '/packs/previews/midnight.png',
    note: 'True black and soft white, easy on the eyes at night.',
  },
  {
    kind: 'motion',
    name: 'Pop',
    file: '/packs/pop.css',
    preview: '/packs/previews/pop.png',
    note: 'Bouncy answer feedback and a pulsing countdown.',
  },
  {
    kind: 'motion',
    name: 'Slide',
    file: '/packs/slide.css',
    preview: '/packs/previews/slide.png',
    note: 'Questions slide in and answers arrive one by one.',
  },
  {
    kind: 'motion',
    name: 'Arcade',
    file: '/packs/arcade.css',
    preview: '/packs/previews/arcade.png',
    note: 'Smooth spring motion on questions, answers, power-ups, results and leaderboards.',
  },
];
// Only the themes and animations above exist. User-made ("custom") skins were removed: they let anyone ship CSS to other people's
// screens through shared quizzes, skin links and live rooms. purgeCustomSkins() deletes what older versions stored.
const OLD_CUSTOM_SKINS_KEY = 'skimquiz-custom-skins';
const packActive = () => {
  try {
    return JSON.parse(localStorage.getItem('skimquiz-packs') || '{}');
  } catch {
    return {};
  }
};
const packBundled = (kind, name) => BUNDLED.find(pack => pack.kind === kind && pack.name === name);
const packValid = (kind, name) => Boolean(packBundled(kind, name));
const packKey = (kind, name) => `skimquiz-pack:${kind}:${name}`;

// The browser keeps a copy only while that pack is selected; choosing Default/Off (or another pack) deletes it.
async function fetchBundled(pack) {
  const response = await fetch(pack.file, { cache: 'no-store' });
  if (!response.ok) throw new Error('missing');
  return response.text();
}
function dropBundledCopy(kind, name) {
  if (name && packBundled(kind, name)) localStorage.removeItem(packKey(kind, name));
}
// Remove any leftover pack entries that are not bundled (including old custom skins and the active-theme pointer to one).
function purgeCustomPacks() {
  Object.keys(localStorage)
    .filter(key => key.startsWith('skimquiz-pack:'))
    .forEach(key => {
      const [, kind, ...rest] = key.split(':');
      if (!packValid(kind, rest.join(':'))) localStorage.removeItem(key);
    });
  const active = packActive();
  let changed = false;
  for (const kind of Object.keys(active))
    if (!packValid(kind, active[kind])) {
      delete active[kind];
      changed = true;
    }
  if (changed) {
    if (Object.keys(active).length) localStorage.setItem('skimquiz-packs', JSON.stringify(active));
    else localStorage.removeItem('skimquiz-packs');
  }
}
// Deletes everything the removed custom-skin feature kept: the skin list in localStorage and background images in IndexedDB.
async function purgeCustomSkins() {
  try {
    localStorage.removeItem(OLD_CUSTOM_SKINS_KEY);
  } catch {
    /* private mode */
  }
  if (!state.db) return;
  try {
    await new Promise(resolve => {
      const tx = state.db.transaction(MEDIA_STORE, 'readwrite');
      const req = tx.objectStore(MEDIA_STORE).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        if (String(cursor.key).startsWith('skin-bg-')) cursor.delete();
        cursor.continue();
      };
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
  } catch {
    /* nothing to clean */
  }
}

async function syncBundledPacks() {
  const active = packActive();
  for (const pack of BUNDLED) if (active[pack.kind] !== pack.name) dropBundledCopy(pack.kind, pack.name);
  for (const pack of BUNDLED) {
    if (active[pack.kind] !== pack.name) continue;
    try {
      const css = await fetchBundled(pack);
      if (css !== localStorage.getItem(packKey(pack.kind, pack.name))) {
        localStorage.setItem(packKey(pack.kind, pack.name), css);
        applyPacks();
      }
    } catch {
      /* offline: keep the copy already stored */
    }
  }
}

// A quiz can ask for one of the bundled animation packs (frontmatter `animation:`). It is fetched and applied only while that
// quiz is being played or hosted, never saved, and removed again by setView when the person leaves play/host/live views.
let quizMotionToken = 0;
function clearQuizAnimation() {
  quizMotionToken += 1;
  document.getElementById('pack-quiz-motion')?.remove();
}
async function useQuizAnimation(name) {
  const key = String(name || '').toLowerCase();
  if (document.getElementById('pack-quiz-motion')?.dataset.name === key) return;
  clearQuizAnimation();
  const pack = BUNDLED.find(item => item.kind === 'motion' && item.name.toLowerCase() === key);
  if (!pack) return;
  const token = quizMotionToken;
  try {
    const css = await fetchBundled(pack);
    if (token !== quizMotionToken) return;
    const node = document.createElement('style');
    node.id = 'pack-quiz-motion';
    node.dataset.name = key;
    node.textContent = css;
    document.head.append(node);
  } catch {
    /* offline: play without the animation */
  }
}

function applyPacks() {
  const active = packActive();
  for (const kind of ['theme', 'motion']) {
    let node = document.getElementById(`pack-${kind}`);
    const css = active[kind] ? localStorage.getItem(packKey(kind, active[kind])) : null;
    if (css == null) {
      node?.remove();
      continue;
    }
    if (!node) {
      node = document.createElement('style');
      node.id = `pack-${kind}`;
      document.head.append(node);
    }
    node.textContent = css;
  }
  // Keep the browser's toolbar colour in step with the top bar (it differs between the default and some themes).
  const bar = document.querySelector('.topbar');
  const meta = document.querySelector('meta[name="theme-color"]');
  const colour = bar ? getComputedStyle(bar).backgroundColor : '';
  if (meta && colour && colour !== 'rgba(0, 0, 0, 0)') meta.content = colour;
}

function packCard(kind, option, selected) {
  const alt = `${option.name || option.label} preview`;
  return `<button class="pack-card${selected ? ' selected' : ''}" data-pack-kind="${kind}" data-pack-name="${escapeHTML(option.name)}" aria-pressed="${selected}">
    <img class="pack-preview" src="${option.preview}" alt="${escapeHTML(alt)}" loading="lazy" width="640" height="400">
    <span class="pack-body"><strong>${escapeHTML(option.name || option.label)}</strong><span class="pack-note">${escapeHTML(option.note)}</span><span class="pack-state">${selected ? 'In use' : 'Use this'}</span></span>
  </button>`;
}

const PACK_GRIDS = [
  ['theme', '#packGridTheme'],
  ['motion', '#packGridMotion'],
];

// The preview cards exist only while the packs page is open; setView calls this on every view change.
function syncPackGrids() {
  if (state.view === 'packs') renderPacks();
  else {
    for (const [, box] of PACK_GRIDS) $(box)?.replaceChildren();
  }
}

function renderPacks() {
  const active = packActive();
  if (state.view === 'packs') {
    for (const [kind, box] of PACK_GRIDS) {
      const options = [{ ...PACK_DEFAULTS[kind] }, ...BUNDLED.filter(pack => pack.kind === kind)];
      $(box).innerHTML = options.map(option => packCard(kind, option, (active[kind] || '') === option.name)).join('');
    }
  }
  const theme = active.theme || PACK_DEFAULTS.theme.label;
  $('#packSummary').textContent = `Theme: ${theme}. Animation: ${active.motion || PACK_DEFAULTS.motion.label}.`;
}

async function choosePack(kind, name) {
  const active = packActive();
  const previous = active[kind];
  if ((previous || '') === name) {
    applyPacks();
    renderPacks();
    return;
  }
  const pack = packBundled(kind, name);
  if (pack) {
    try {
      localStorage.setItem(packKey(kind, name), await fetchBundled(pack));
    } catch {
      toast('Could not download that pack. Check your connection.', 'error');
      return;
    }
  }
  if (name) active[kind] = name;
  else delete active[kind];
  if (Object.keys(active).length) localStorage.setItem('skimquiz-packs', JSON.stringify(active));
  else localStorage.removeItem('skimquiz-packs');
  if (previous && previous !== name) dropBundledCopy(kind, previous);
  applyPacks();
  renderPacks();
}

/* ---------- Reading & focus comfort (per-device, never forced by host) ---------- */
const COMFORT_KEY = 'skimquiz-comfort';
const DEFAULT_COMFORT = { font: 'sans', text: 'normal', layout: 'tiles', hideTimer: false, extraTime: 0 };
function getComfort() {
  try {
    const raw = JSON.parse(localStorage.getItem(COMFORT_KEY) || '{}');
    return {
      font: ['sans', 'serif', 'mono', 'wide'].includes(raw.font) ? raw.font : 'sans',
      text: ['normal', 'large', 'xl'].includes(raw.text) ? raw.text : 'normal',
      layout: ['tiles', 'list', 'compact'].includes(raw.layout) ? raw.layout : 'tiles',
      hideTimer: Boolean(raw.hideTimer),
      extraTime: [50, 100].includes(raw.extraTime) ? raw.extraTime : 0,
    };
  } catch {
    return { ...DEFAULT_COMFORT };
  }
}
function applyComfort(cf = getComfort()) {
  const r = document.documentElement;
  if (cf.font !== 'sans') r.dataset.font = cf.font;
  else delete r.dataset.font;
  if (cf.text !== 'normal') r.dataset.text = cf.text;
  else delete r.dataset.text;
  if (cf.layout !== 'tiles') r.dataset.layout = cf.layout;
  else delete r.dataset.layout;
  if (cf.hideTimer) r.dataset.hideTimer = '1';
  else delete r.dataset.hideTimer;
}
function saveComfort(patch) {
  const next = { ...getComfort(), ...patch };
  try {
    if (next.font === 'sans' && next.text === 'normal' && next.layout === 'tiles' && !next.hideTimer && !next.extraTime)
      localStorage.removeItem(COMFORT_KEY);
    else localStorage.setItem(COMFORT_KEY, JSON.stringify(next));
  } catch {
    /* private mode */
  }
  applyComfort(next);
  renderComfort(next);
}
function renderComfort(cf = getComfort()) {
  if ($('#comfortFont')) $('#comfortFont').value = cf.font;
  if ($('#comfortText')) $('#comfortText').value = cf.text;
  if ($('#comfortLayout')) $('#comfortLayout').value = cf.layout;
  if ($('#comfortHideTimer')) $('#comfortHideTimer').checked = cf.hideTimer;
  if ($('#comfortExtraTime')) $('#comfortExtraTime').value = String(cf.extraTime);
}

/* ---------- 1-Click Study Vibe presets ---------- */
const STUDY_VIBES = {
  cram: {
    label: '2 AM Cram',
    theme: 'midnight',
    motion: '',
    sound: 'lofi',
    comfort: { font: 'sans', text: 'normal', layout: 'list', hideTimer: false },
  },
  arcade: {
    label: 'Arcade Classroom',
    theme: 'playful',
    motion: 'arcade',
    sound: 'chiptune',
    comfort: { font: 'sans', text: 'normal', layout: 'tiles', hideTimer: false },
  },
  exam: {
    label: 'Exam Simulator',
    theme: '',
    motion: '',
    sound: 'off',
    comfort: { font: 'serif', text: 'normal', layout: 'list', hideTimer: false },
  },
  focus: {
    label: 'Calm Focus',
    theme: '',
    motion: '',
    sound: 'minimal',
    comfort: { font: 'wide', text: 'large', layout: 'list', hideTimer: true },
  },
};
async function applyStudyVibe(key) {
  const vibe = STUDY_VIBES[key];
  if (!vibe) return;
  saveComfort(vibe.comfort);
  try {
    if (vibe.sound === 'off') localStorage.removeItem(SOUND_KEY);
    else localStorage.setItem(SOUND_KEY, vibe.sound);
  } catch {
    /* ignore */
  }
  renderSoundControls();
  if (vibe.sound !== 'off')
    ensureSound()
      .then(() => sqSound('ok'))
      .catch(() => {});
  await choosePack('theme', vibe.theme);
  await choosePack('motion', vibe.motion);
  toast(`${vibe.label} applied.`, 'success');
}

const SOUND_NOTES = {
  off: 'Off. Nothing is downloaded.',
  minimal: 'Crisp Minimal: clean chimes and ticks (~2 KB synth, no audio files).',
  chiptune: '8-bit Chiptune: retro arcade beeps and arpeggios (~2 KB synth).',
  lofi: 'Soft Lo-fi: warm mellow chords for late-night studying (~2 KB synth).',
};
function renderSoundControls() {
  const profile = soundProfile();
  const sel = $('#soundProfile');
  if (sel) sel.value = profile;
  const volWrap = $('#soundVolWrap');
  if (volWrap) volWrap.hidden = profile === 'off';
  const vol = $('#soundVolume');
  if (vol) vol.value = String(Math.round(soundVolume() * 100));
  if ($('#soundNote')) $('#soundNote').textContent = SOUND_NOTES[profile] || SOUND_NOTES.off;
}

function bindPacks() {
  $('#openPacksButton').addEventListener('click', () => setView('packs'));
  applyComfort();
  renderComfort();
  renderSoundControls();
  if (soundOn()) ensureSound().catch(() => {});
  $('#soundProfile')?.addEventListener('change', async e => {
    const val = e.target.value;
    try {
      if (val === 'off') localStorage.removeItem(SOUND_KEY);
      else localStorage.setItem(SOUND_KEY, val);
    } catch {
      /* private mode */
    }
    renderSoundControls();
    if (val !== 'off') {
      try {
        await ensureSound();
        sqSound('ok');
      } catch {
        toast('Could not load sound effects.', 'error');
      }
    }
  });
  $('#soundVolume')?.addEventListener('change', e => {
    try {
      localStorage.setItem(SOUND_VOL_KEY, String(e.target.value));
    } catch {
      /* ignore */
    }
    sqSound('ok');
  });
  $('#soundTestButton')?.addEventListener('click', async () => {
    try {
      await ensureSound();
      sqSound('streak');
    } catch {
      toast('Could not play sound.', 'error');
    }
  });
  $('#comfortFont')?.addEventListener('change', e => saveComfort({ font: e.target.value }));
  $('#comfortText')?.addEventListener('change', e => saveComfort({ text: e.target.value }));
  $('#comfortLayout')?.addEventListener('change', e => saveComfort({ layout: e.target.value }));
  $('#comfortHideTimer')?.addEventListener('change', e => saveComfort({ hideTimer: e.target.checked }));
  $('#comfortExtraTime')?.addEventListener('change', e => saveComfort({ extraTime: Number(e.target.value) }));
  $$('[data-vibe]').forEach(btn =>
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      await applyStudyVibe(btn.dataset.vibe);
      btn.disabled = false;
    })
  );
  $('#vibeResetButton')?.addEventListener('click', async () => {
    saveComfort({ ...DEFAULT_COMFORT });
    try {
      localStorage.removeItem(SOUND_KEY);
      localStorage.removeItem(SOUND_VOL_KEY);
    } catch {
      /* ignore */
    }
    renderSoundControls();
    await choosePack('theme', '');
    await choosePack('motion', '');
    toast('Appearance, reading and sound reset to defaults.');
  });
  $('#exportBackupButton')?.addEventListener('click', async () => {
    try {
      await ensureBackup();
      await exportLibraryBackup();
    } catch (error) {
      toast(error.message, 'error');
    }
  });
  $('#importBackupButton')?.addEventListener('click', () => $('#backupFileInput')?.click());
  $('#forgetDeviceButton')?.addEventListener('click', async () => {
    try {
      await ensureBackup();
      await forgetThisDevice();
    } catch (error) {
      toast(error.message, 'error');
    }
  });
  $('#moveSendButton')?.addEventListener('click', async () => {
    try {
      await ensureBackup();
      await sendToDevice();
    } catch (error) {
      toast(error.message, 'error');
    }
  });
  $('#backupFileInput')?.addEventListener('change', async e => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) {
      try {
        await ensureBackup();
        await importLibraryBackup(file);
      } catch (error) {
        toast(error.message, 'error');
      }
    }
  });
  document.addEventListener('click', async event => {
    const card = event.target.closest('[data-pack-kind]');
    if (!card || card.disabled) return;
    card.disabled = true;
    await choosePack(card.dataset.packKind, card.dataset.packName);
    card.disabled = false;
  });
}

async function init() {
  bindEvents();
  if (typeof bindLanguagePicker === 'function') bindLanguagePicker();
  purgeCustomPacks();
  bindPacks();
  renderPacks();
  applyPacks();
  syncBundledPacks();
  const link = location.hash.match(/^#join=([A-Za-z0-9]{4,8})(?:\.([\w-]{20,}))?$/);
  if (link) {
    $('#roomCode').value = link[1].toUpperCase();
    state.joinKey = link[2] || '';
    history.replaceState(null, '', location.pathname);
    setView('join');
    $('#playerName').select();
    ensurePlayer();
  }
  // The teacher's phone as a remote for a live room (17-remote.js): /#remote=CODE.KEY.SECRET
  const remoteLink = location.hash.match(/^#remote=([A-Za-z0-9]{4,8})\.([\w-]*)\.([\w-]{16,})$/);
  if (remoteLink) {
    history.replaceState(null, '', location.pathname);
    ensureRemote()
      .then(() => openRemote(remoteLink[1].toUpperCase(), remoteLink[2], remoteLink[3]))
      .catch(err => toast(err.message, 'error'));
  }
  const board = location.hash.match(/^#board=([A-Za-z0-9]{4,8})$/);
  if (board) {
    history.replaceState(null, '', location.pathname);
    openBoard(board[1].toUpperCase());
  }
  const openHomeworkHash = () => {
    const homework = location.hash.match(/^#hw=([zr][\w-]+|s[a-z2-9]{9}\.[\w-]{22})$/);
    if (homework) {
      history.replaceState(null, '', location.pathname);
      ensureHomework()
        .then(() => homeworkOpenLink(homework[1]))
        .catch(err => toast(err.message, 'error'));
    }
  };
  openHomeworkHash();
  window.addEventListener('hashchange', openHomeworkHash);
  if (/^#q=/.test(location.hash))
    ensureShare()
      .then(() => openShareHash())
      .catch(err => toast(err.message, 'error'));
  window.addEventListener('hashchange', () => {
    if (/^#q=/.test(location.hash))
      ensureShare()
        .then(() => openShareHash())
        .catch(err => toast(err.message, 'error'));
  });
  // One-time link from "Move to another device" (11-backup.js): /#move=ID.KEY.TOKEN
  const openMoveHash = () => {
    const move = location.hash.match(/^#move=([a-z2-9]{9})\.([\w-]{22})\.([0-9a-f]{48})$/);
    if (!move) return;
    history.replaceState(null, '', location.pathname);
    ensureBackup()
      .then(() => receiveFromDevice(move[1], move[2], move[3]))
      .catch(err => toast(err.message, 'error'));
  };
  openMoveHash();
  window.addEventListener('hashchange', openMoveHash);
  // Old custom-skin links (#skin=...) are ignored: custom skins no longer exist.
  // "Continue on another device" link from a teacher's live game (07-live-host.js hostContinueLink).
  const hostLink = location.hash.match(
    /^#host=([A-Z0-9]{4,8})\.([\w-]{8,80})\.([\w+/=-]{20,})\.([\w+/=-]{20,})\.(\d{10,15})$/
  );
  if (hostLink) {
    history.replaceState(null, '', location.pathname);
    const rec = {
      code: hostLink[1],
      token: hostLink[2],
      keyText: hostLink[3],
      resumeKey: hostLink[4],
      expiresAt: Number(hostLink[5]),
      title: '',
      at: Date.now(),
    };
    ensureHost()
      .then(() => resumeHosting(rec))
      .catch(err => toast(err.message, 'error'));
  }
  if (/^#skin=/.test(location.hash)) {
    history.replaceState(null, '', location.pathname);
    toast('Custom skins are no longer supported. Pick one of the built-in themes in Settings.');
  }
  updateConnection();
  try {
    state.db = await openDatabase();
    purgeCustomSkins();
    await refreshLibrary();
    bindBackupBanner();
    syncBackupBanner();
    syncHostResumeBanner();
    syncSupportBanner();
    // A folder backup older than a day is refreshed quietly at start (only if the browser still allows it without a click).
    if (Date.now() - (Number(localStorage.getItem('skimquiz-backup-at')) || 0) > 86400e3)
      autoBackupFolder().then(folder => {
        if (folder) runAutoBackup(false);
      });
    $('#storageNote').textContent =
      'IndexedDB is ready. Quizzes stay in this browser until you delete them or clear site data.';
  } catch (error) {
    $('#storageNote').textContent = error.message;
    toast(error.message, 'error');
  }
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let swReloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || swReloaded) return;
      if (['play', 'host', 'livePlayer', 'make'].includes(state.view)) return;
      swReloaded = true;
      location.reload();
    });
    navigator.serviceWorker
      .register('/sw.js')
      .then(reg => reg.update().catch(() => {}))
      .catch(error => console.warn('Service worker registration failed:', error));
  }
}

init();
