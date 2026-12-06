'use strict';

const CACHE_NAME = 'BotGenk-pwa-v172';
const PRECACHE_ASSETS = [
  '/offline.html',
  '/assets/offline.js',
  '/manifest.json',
  '/privacy',
  '/terms',
  '/assets/botgenk-icon.png',
  '/assets/theme.css',
  '/assets/page.css',
  '/assets/palette.css?v=5.8',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) return caches.delete(key);
        })
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // Jangan pernah cache request POST, API, socket, atau auth
  if (req.method !== 'GET' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws') || url.pathname.includes('auth') || url.pathname === '/login' || url.pathname === '/register') {
    return;
  }

  // 1. Navigasi HTML: Network First -> Fallback Offline Page
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match('/offline.html'))
    );
    return;
  }

  if (url.pathname.includes('auth.css') || url.pathname.includes('auth-page.js')) {
    event.respondWith(
      fetch(req).catch(() => caches.match(req))
    );
    return;
  }

  if (url.origin === self.origin && (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/js/'))) {
    event.respondWith(
      fetch(req).then((res) => {
        if (res && res.status === 200) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, clone));
        }
        return res;
      }).catch(() => caches.match(req))
    );
  }
});
