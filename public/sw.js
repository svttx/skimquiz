/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

const CACHE_NAME = 'skimquiz-shell-v122';
const APP_SHELL = [
  '/',
  '/index.html',
  '/styles.css',
  '/js/00-boot.js',
  '/js/00-loader.js',
  '/js/00-i18n.js',
  '/js/01-core.js',
  '/js/01b-media.js',
  '/js/02-parser.js',
  '/js/02d-kinds.js',
  '/js/15-pictures.js',
  '/js/16-import.js',
  '/js/17-remote.js',
  '/js/02b-formats.js',
  '/js/02c-game.js',
  '/js/03-editor-library.js',
  '/js/04-plaintext.js',
  '/js/05-builder.js',
  '/js/06-local-play.js',
  '/js/06b-formats-play.js',
  '/js/06c-study.js',
  '/js/06d-exam.js',
  '/js/06e-mistakes.js',
  '/exam.css',
  '/js/07-live-host.js',
  '/js/07b-lesson-live.js',
  '/js/07c-modes.js',
  '/js/08-live-player.js',
  '/js/08b-homework.js',
  '/js/08c-board.js',
  '/js/09-events.js',
  '/js/10-packs-init.js',
  '/js/10c-sound.js',
  '/js/11-backup.js',
  '/js/12-share.js',
  '/js/13-sheets.js',
  '/js/14-print.js',
  '/qr.js',
  '/manifest.webmanifest',
  '/assets/icon.svg',
];

self.addEventListener('install', event => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(APP_SHELL.map(url => new Request(url, { cache: 'reload' })));
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter(
            name => (name.startsWith('skimquiz-shell-') || name.startsWith('sprintquiz-shell-')) && name !== CACHE_NAME
          )
          .map(name => caches.delete(name))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (
    request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/room/') ||
    url.pathname.startsWith('/packs/') ||
    url.pathname.startsWith('/content/')
  )
    return;

  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (response.ok) {
            const cache = await caches.open(CACHE_NAME);
            cache.put('/', response.clone());
          }
          return response;
        } catch {
          return (await caches.match('/')) || (await caches.match('/index.html')) || Response.error();
        }
      })()
    );
    return;
  }

  if (url.pathname.startsWith('/i18n/')) {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (response.ok && response.type === 'basic') {
            const cache = await caches.open(CACHE_NAME);
            cache.put(request, response.clone());
          }
          return response;
        } catch {
          return (await caches.match(request)) || Response.error();
        }
      })()
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cached = await caches.match(request);
      if (cached) return cached;
      try {
        const response = await fetch(request);
        if (response.ok && response.type === 'basic') {
          const cache = await caches.open(CACHE_NAME);
          cache.put(request, response.clone());
        }
        return response;
      } catch {
        return Response.error();
      }
    })()
  );
});
