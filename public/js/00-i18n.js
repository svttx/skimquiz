/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* ---------- Interface languages ----------
   The app is written in English. For another language this file swaps English interface text for the translation as it
   appears on screen (text nodes and the placeholder / aria-label / title / alt attributes), using /i18n/<lang>.json:
   { "v": version, "dir": "ltr|rtl", "t": { "English": "Translation" }, "p": { "QUESTION {0} / {1}": "..." } }.
   "p" entries match text whose numbers vary; {0}, {1}... stand for the numbers in order.
   Quiz content (questions, answers, titles, names) is never translated: see I18N_SKIP.
   English costs nothing: no observer is attached. The chosen dictionary is kept in localStorage so it applies on load. */

const I18N_LANGS = {
  en: 'English',
  kk: 'Қазақша',
  ru: 'Русский',
  ar: 'العربية',
  fr: 'Français',
  es: 'Español',
  pt: 'Português',
  de: 'Deutsch',
  tr: 'Türkçe',
  zh: '中文（简体）',
};
const I18N_VERSION = 23; // bump when a dictionary changes, so browsers fetch it again
const I18N_ATTRS = ['placeholder', 'aria-label', 'title', 'alt'];
// Elements whose text is quiz content or a person's name, never interface text.
const I18N_SKIP = [
  'script',
  'style',
  'textarea',
  '#langSelect',
  'pre',
  'code',
  'svg',
  '[translate="no"]',
  '[data-no-i18n]',
  '.qk-order-text',
  '.qk-match-row > span',
  '.qk-match option:not([value=""])',
  '.qk-group-item',
  '.qk-chip',
  '.qk-cloud',
  '.qk-open-list',
  '.open-mark p',
  '.play-question',
  '.play-option-copy',
  '.flash-text',
  '.flash-front-small',
  '.preview-body',
  '#previewTitle',
  '.exam-question',
  '.exam-opt-text',
  '.exam-ov-text',
  '.exam-rev-text',
  '.exam-explain',
  '.end-review-q',
  '.end-review-why',
  '.end-review-line strong',
  '.slide-text',
  '.slide-list',
  '.slide-notes',
  '.slide-host-notes',
  '.passage-text',
  '.ticket-answer',
  '.ticket-anchors',
  '.fb-q',
  '.fb-opt-text',
  '.host-bar-text',
  '.host-question-info strong',
  '.lb-name',
  '.board-name',
  '.podium-name',
  '.player-row span:first-child',
  '.quiz-card:not(.pick) h3',
  '.quiz-body > p',
  '.gallery-item h3',
  '.gallery-item p',
  '.gallery-card-body h3',
  '.gallery-card-body p',
  '.mk-rail-prompt',
  '#claimSid',
  '.bq-opt input',
  '.shared-card h1',
  '.shared-card > p:not(.muted)',
  '.share-row strong',
  '.share-body-title',
  '.result-hero strong',
  '.answer-feedback strong',
  '.typed-answer',
  '.countdown-label',
  '.pack-note',
  '.exam-result-title > .exam-small:first-child',
].join(',');

const i18n = { lang: 'en', dict: null, map: null, patterns: [], observer: null, harvest: null };
const i18nOriginal = new WeakMap(); // text node -> English text
const i18nWritten = new WeakMap(); // text node -> the translation we wrote (to ignore our own mutation)
const i18nAttrOriginal = new WeakMap(); // element -> Map(attr -> English)

function currentLang() {
  return i18n.lang;
}

function i18nLoadStored() {
  try {
    const lang = localStorage.getItem('skimquiz-lang');
    if (!lang || lang === 'en' || !I18N_LANGS[lang]) return;
    const stored = JSON.parse(localStorage.getItem('skimquiz-lang-dict') || 'null');
    if (stored?.lang === lang && stored.v === I18N_VERSION) i18nUse(lang, stored.dict);
  } catch {
    /* stay in English */
  }
}

function i18nUse(lang, dict) {
  i18n.lang = lang;
  i18n.dict = dict;
  i18n.map = new Map(Object.entries(dict?.t || {}));
  i18n.patterns = Object.entries(dict?.p || {}).map(([from, to]) => {
    // Numbered groups (not named ones) so the ES2015 build for old phones can run it; `names` remembers which placeholder is which.
    const names = [];
    const source = from.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\d|s)\}/g, (all, n) => {
      names.push(n);
      return n === 's' ? '(.+?)' : '(\\d[\\d,.:\\u00a0]*?)';
    });
    return { re: new RegExp(`^${source}$`), to, num: /\{\d\}/.test(from), names };
  });
  const root = document.documentElement;
  root.lang = lang;
  root.dir = dict?.dir === 'rtl' ? 'rtl' : 'ltr';
}

// Translation of one piece of English, or null when there is none.
function i18nText(text) {
  if (!i18n.map) return null;
  if (/\s{2}|[\n\t]/.test(text)) text = text.replace(/\s+/g, ' ');
  const direct = i18n.map.get(text);
  if (direct != null) return direct;
  const digits = /\d/.test(text);
  for (const { re, to, num, names } of i18n.patterns) {
    if (num && !digits) continue;
    const match = re.exec(text);
    if (match)
      return to.replace(/\{(\d|s)\}/g, (all, n) => {
        const at = names.indexOf(n);
        return (at >= 0 && match[at + 1] != null ? match[at + 1] : all).trim();
      });
  }
  return null;
}
// For code that builds strings itself (confirm dialogs, document.title).
function i18nT(text) {
  return i18nText(String(text)) ?? String(text);
}

const i18nSkipped = element => Boolean(element?.closest?.(I18N_SKIP));

function i18nNode(node) {
  const original = i18nOriginal.get(node);
  const current = node.nodeValue;
  // A value we did not write is new English from the app.
  const english = original != null && i18nWritten.get(node) === current ? original : current;
  if (english !== original) i18nOriginal.set(node, english);
  const trimmed = english.trim();
  if (!trimmed || !/[A-Za-z]/.test(trimmed)) return;
  if (i18n.harvest) i18n.harvest.add(trimmed);
  const translated = i18n.lang === 'en' ? null : i18nText(trimmed);
  const next = translated == null ? english : english.replace(trimmed, translated);
  if (next !== current) {
    i18nWritten.set(node, next);
    node.nodeValue = next;
  } else i18nWritten.set(node, current);
}

function i18nAttrs(element) {
  let originals = i18nAttrOriginal.get(element);
  for (const name of I18N_ATTRS) {
    if (!element.hasAttribute(name)) continue;
    const value = element.getAttribute(name);
    if (!originals) {
      originals = new Map();
      i18nAttrOriginal.set(element, originals);
    }
    const known = originals.get(name);
    const english = known && known.written === value ? known.en : value;
    const trimmed = english.trim();
    if (!/[A-Za-z]/.test(trimmed)) continue;
    if (i18n.harvest) i18n.harvest.add(trimmed);
    const translated = i18n.lang === 'en' ? null : i18nText(trimmed);
    const next = translated ?? english;
    originals.set(name, { en: english, written: next });
    if (next !== value) element.setAttribute(name, next);
  }
}

function i18nTree(root) {
  if (!root) return;
  if (root.nodeType === Node.TEXT_NODE) {
    if (!i18nSkipped(root.parentElement)) i18nNode(root);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE || i18nSkipped(root)) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: node =>
      node.nodeType === Node.ELEMENT_NODE && node !== root && node.matches(I18N_SKIP)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  for (let node = walker.currentNode; node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) i18nNode(node);
    else i18nAttrs(node);
  }
}

function i18nObserve() {
  if (i18n.observer || (i18n.lang === 'en' && !i18n.harvest)) return;
  i18n.observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'childList') record.addedNodes.forEach(node => i18nTree(node));
      else if (record.type === 'characterData') {
        if (!i18nSkipped(record.target.parentElement)) i18nNode(record.target);
      } else if (record.type === 'attributes' && !i18nSkipped(record.target)) i18nAttrs(record.target);
    }
  });
  i18n.observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: I18N_ATTRS,
  });
}

async function i18nFetch(lang) {
  const response = await fetch(`/i18n/${lang}.json`, { cache: 'no-cache' });
  if (!response.ok) throw new Error('missing');
  const dict = await response.json();
  try {
    localStorage.setItem('skimquiz-lang-dict', JSON.stringify({ lang, v: I18N_VERSION, dict }));
  } catch {
    /* storage full: works for this visit */
  }
  return dict;
}

// Called from Settings. Re-translates everything on screen from the stored English originals.
async function setLanguage(lang) {
  if (!I18N_LANGS[lang]) lang = 'en';
  try {
    localStorage.setItem('skimquiz-lang', lang);
  } catch {
    /* private mode */
  }
  if (lang === 'en') {
    i18nUse('en', null);
    try {
      localStorage.removeItem('skimquiz-lang-dict');
    } catch {
      /* ignore */
    }
  } else {
    let dict;
    try {
      dict = await i18nFetch(lang);
    } catch {
      if (typeof toast === 'function') toast('Could not download that language. Check your connection.', 'error');
      return false;
    }
    i18nUse(lang, dict);
  }
  i18nTree(document.documentElement);
  i18nObserve();
  const select = document.getElementById('langSelect');
  if (select) select.value = i18n.lang;
  return true;
}

// First visit: follow the browser's language when the app has it.
function i18nDetect() {
  try {
    if (localStorage.getItem('skimquiz-lang')) return null;
  } catch {
    return null;
  }
  const langs =
    Array.isArray(navigator.languages) && navigator.languages.length
      ? navigator.languages
      : [navigator.language || navigator.userLanguage || ''];
  for (const tag of langs) {
    const code = String(tag).toLowerCase().split(/[-_]/)[0];
    if (code === 'en') return null;
    if (I18N_LANGS[code]) return code;
  }
  return null;
}

(function i18nBoot() {
  i18nLoadStored();
  const nativeConfirm = window.confirm.bind(window);
  window.confirm = message => nativeConfirm(i18nT(message));
  const start = () => {
    if (i18n.lang !== 'en') {
      i18nTree(document.documentElement);
      i18nObserve();
    }
    document.documentElement.removeAttribute('data-i18n-wait');
    let saved = '';
    try {
      saved = localStorage.getItem('skimquiz-lang') || '';
    } catch {
      /* ignore */
    }
    const detected = i18nDetect();
    if (detected) setLanguage(detected);
    else if (saved && saved !== 'en' && I18N_LANGS[saved] && i18n.lang === 'en') setLanguage(saved);
    // A stored translation is refreshed in the background, so a server update reaches this browser on the next visit or sooner.
    else if (i18n.lang !== 'en') {
      const lang = i18n.lang;
      const before = JSON.stringify(i18n.dict);
      i18nFetch(lang)
        .then(dict => {
          if (i18n.lang === lang && JSON.stringify(dict) !== before) {
            i18nUse(lang, dict);
            i18nTree(document.documentElement);
          }
        })
        .catch(() => {});
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();

// Settings: the language picker (#langSelect).
function bindLanguagePicker() {
  const select = document.getElementById('langSelect');
  if (!select) return;
  select.replaceChildren(...Object.entries(I18N_LANGS).map(([code, name]) => new Option(name, code)));
  select.value = i18n.lang;
  select.addEventListener('change', async () => {
    select.disabled = true;
    const ok = await setLanguage(select.value);
    if (!ok) select.value = i18n.lang;
    select.disabled = false;
  });
}
