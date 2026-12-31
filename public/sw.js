const CACHE_NAME = 'ads-hisab-pwa-v82-169';
const ASSETS = ['./', './index.html', './style.css?v=82-169', './app.js?v=82-169', './firebase-auth-bridge.js?v=82-169', './manifest.json', './icon.svg', './pwa-192x192.png', './pwa-512x512.png', './apple-touch-icon.png', './ads-park-video.html', './assets/mp4-muxer.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE_NAME).then(c => c.addAll(ASSETS)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener('message', e => {
  if (e.data && e.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const targetUrl = (e.notification.data && e.notification.data.url) || './';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      for (const client of list) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
    })
  );
});

self.addEventListener('push', e => {
  let payload = { title: 'Ads Hisab Manager Pro', body: 'You have a new alert.', url: './' };
  try { if (e.data) payload = { ...payload, ...e.data.json() }; } catch (_) {
    try { if (e.data) payload.body = e.data.text(); } catch (__) {}
  }
  e.waitUntil(
    self.registration.showNotification(payload.title || 'Ads Hisab Manager Pro', {
      body: payload.body || '',
      icon: './pwa-192x192.png',
      badge: './pwa-192x192.png',
      tag: payload.tag || 'ads-hisab-push',
      renotify: true,
      data: { url: payload.url || './' }
    })
  );
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  const isAppShell = url.pathname === '/' || /\.(html|js|css)$/i.test(url.pathname);
  e.respondWith(
    fetch(isAppShell ? new Request(e.request, { cache: 'no-store' }) : e.request)
      .then(res => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request).then(r => r || caches.match('./index.html')))
  );
});
