/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
/* Apply saved theme/animation packs and reading comfort settings before first paint so nothing flashes. */
try {
  var a = JSON.parse(localStorage.getItem('skimquiz-packs') || '{}');
  // Only the built-in packs may load. Anything else (such as a custom skin left by an older version) is skipped here and
  // deleted by purgeCustomPacks() once the app starts.
  var BUILT_IN = { theme: ['Classic', 'Playful', 'Midnight'], motion: ['Pop', 'Slide', 'Arcade'] };
  ['theme', 'motion'].forEach(function (k) {
    var c = a[k] && BUILT_IN[k].indexOf(a[k]) !== -1 ? localStorage.getItem('skimquiz-pack:' + k + ':' + a[k]) : null;
    if (c != null) {
      var s = document.createElement('style');
      s.id = 'pack-' + k;
      s.textContent = c;
      document.head.appendChild(s);
    }
  });
  var cf = JSON.parse(localStorage.getItem('skimquiz-comfort') || '{}');
  var r = document.documentElement;
  if (cf.font && cf.font !== 'sans') r.dataset.font = cf.font;
  if (cf.text && cf.text !== 'normal') r.dataset.text = cf.text;
  if (cf.layout && cf.layout !== 'tiles') r.dataset.layout = cf.layout;
  if (cf.hideTimer) r.dataset.hideTimer = '1';
  // Interface language (js/00-i18n.js): hide the page until the English text is swapped, at most 1.5 s.
  var lg = localStorage.getItem('skimquiz-lang');
  var ld = lg && lg !== 'en' ? JSON.parse(localStorage.getItem('skimquiz-lang-dict') || 'null') : null;
  if (ld && ld.lang === lg) {
    r.lang = lg;
    if (ld.dict && ld.dict.dir === 'rtl') r.dir = 'rtl';
    r.setAttribute('data-i18n-wait', '');
    setTimeout(function () {
      r.removeAttribute('data-i18n-wait');
    }, 1500);
  }
} catch (e) {}

/* Tiny legacy browser polyfills (Android 5+ / Chrome 51+ / iOS 10+ / old WebViews). Pure ES5 so it never throws a syntax error. */
(function () {
  try {
    if (typeof globalThis === 'undefined') window.globalThis = window;
    if (!Object.fromEntries) {
      Object.fromEntries = function (entries) {
        var obj = {};
        if (!entries) return obj;
        for (var i = 0; i < entries.length; i += 1) obj[entries[i][0]] = entries[i][1];
        return obj;
      };
    }
    // Chrome 51-68 / iOS 10-11 gaps used by the app (the ES2015 build in scripts/build-compat.mjs converts syntax, not built-ins).
    if (!Object.entries)
      Object.entries = function (o) {
        return Object.keys(o).map(function (k) {
          return [k, o[k]];
        });
      };
    if (!Object.values)
      Object.values = function (o) {
        return Object.keys(o).map(function (k) {
          return o[k];
        });
      };
    if (!String.prototype.padStart) {
      String.prototype.padStart = function (len, fill) {
        var s = String(this);
        fill = fill === undefined ? ' ' : String(fill);
        if (s.length >= len || !fill) return s;
        var pad = '';
        while (pad.length < len - s.length) pad += fill;
        return pad.slice(0, len - s.length) + s;
      };
    }
    if (!String.prototype.padEnd) {
      String.prototype.padEnd = function (len, fill) {
        var s = String(this);
        fill = fill === undefined ? ' ' : String(fill);
        if (s.length >= len || !fill) return s;
        var pad = '';
        while (pad.length < len - s.length) pad += fill;
        return s + pad.slice(0, len - s.length);
      };
    }
    if (typeof Promise !== 'undefined' && !Promise.prototype.finally) {
      Promise.prototype.finally = function (fn) {
        return this.then(
          function (v) {
            return Promise.resolve(fn()).then(function () {
              return v;
            });
          },
          function (e) {
            return Promise.resolve(fn()).then(function () {
              throw e;
            });
          }
        );
      };
    }
    if (!Array.prototype.flat) {
      Array.prototype.flat = function (depth) {
        depth = depth === undefined ? 1 : Number(depth);
        var out = [];
        (function add(list, d) {
          for (var i = 0; i < list.length; i += 1) {
            if (Array.isArray(list[i]) && d > 0) add(list[i], d - 1);
            else out.push(list[i]);
          }
        })(this, depth);
        return out;
      };
    }
    if (!Array.prototype.flatMap) {
      Array.prototype.flatMap = function (fn, thisArg) {
        var out = [];
        for (var i = 0; i < this.length; i += 1) {
          var res = fn.call(thisArg, this[i], i, this);
          if (Array.isArray(res)) out.push.apply(out, res);
          else out.push(res);
        }
        return out;
      };
    }
    if (!String.prototype.matchAll) {
      String.prototype.matchAll = function (re) {
        var flags = re.flags || '';
        if (flags.indexOf('g') === -1) flags += 'g';
        var rx = new RegExp(re.source, flags);
        var out = [];
        var m;
        while ((m = rx.exec(this)) !== null) {
          out.push(m);
          if (m[0] === '') rx.lastIndex += 1;
        }
        return out;
      };
    }
    if (typeof HTMLDialogElement === 'undefined' || !HTMLDialogElement.prototype.showModal) {
      var patchDialog = function (el) {
        if (!el || el.showModal) return;
        el.showModal = function () {
          el.setAttribute('open', '');
          el.classList.add('is-fallback-open');
        };
        el.close = function () {
          el.removeAttribute('open');
          el.classList.remove('is-fallback-open');
        };
      };
      document.addEventListener('DOMContentLoaded', function () {
        var dialogs = document.querySelectorAll('dialog');
        for (var i = 0; i < dialogs.length; i += 1) patchDialog(dialogs[i]);
      });
    }
  } catch (e) {}
})();
