/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
/* Picks which copy of the app's scripts this browser gets, then loads them in order.
   Modern browsers get /js/. Older ones (for example Android 5 to 10 phones that never updated Chrome, or iOS before 15) get
   /js-es5/, the same code converted to ES2015 by `npm run build`. The test: Array.prototype.at, which every browser able to run
   the modern files has, and none of the older ones (js/00-boot.js does not add it). Written in plain ES5 so every browser can run it.
   Where /js-es5/ does not exist (running the source folder directly), the Wi-Fi hub serves the /js/ file instead. */
(function () {
  var dir = typeof [].at === 'function' ? '/js/' : '/js-es5/';
  window.SKIMQUIZ_JS = dir;
  var names = ['00-i18n', '01-core', '08c-board', '09-events', '10-packs-init'];
  for (var i = 0; i < names.length; i += 1) {
    var script = document.createElement('script');
    script.src = dir + names[i] + '.js';
    script.async = false; // run in this order, like the deferred tags they replace
    document.body.appendChild(script);
  }
})();
