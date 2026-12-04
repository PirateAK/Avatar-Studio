/* sw.js — offline shell for the Avatar Studio PWA.
   API calls (/api/*) are never cached: they depend on live credentials and
   return generation results. */

const CACHE = 'avatar-studio-shell-v34';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './js/main.js',
  './js/util.js',
  './js/storage.js',
  './js/ai.js',
  './js/stage.js',
  './js/parts.js',
  './js/sockets.js',
  './js/assembly.js',
  './js/poses.js',
  './js/arena.js',
  './js/model-preview.js',
  './js/arena/economy.js',
  './js/vendor/three/three.module.js',
  './js/vendor/three/three.core.js',
  './js/viewports.js',
  './js/setup.js',
  './js/library.js',
  './js/workbench.js',
  './js/arena/rules.js',
  './js/arena/match.js',
  './renders/beast_test/tripo_mech_beast_v1.glb',
  './js/starter.js',
  './starter/side_left.png',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;        // skip cross-origin
  if (url.pathname.startsWith('/api/')) return;           // never cache the API

  /* navigation: network-first so updates land, cache fallback for offline */
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then(r => {
          const copy = r.clone();
          caches.open(CACHE).then(c => c.put('./index.html', copy));
          return r;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  /* everything else: network-first so edits land on reload, cache fallback for offline */
  event.respondWith(
    fetch(event.request).then(r => {
      if (r.ok && r.type === 'basic') {
        const copy = r.clone();
        caches.open(CACHE).then(c => c.put(event.request, copy));
      }
      return r;
    }).catch(() => caches.match(event.request))
  );
});
