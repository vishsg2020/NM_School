// Service worker: push notifications only (no caching; pages always load fresh from the server).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Nalla Malayalam Language Academy', {
    body: d.body || '', tag: d.tag || undefined, renotify: !!d.tag,
    icon: '/img/icon-192.png', badge: '/img/icon-192.png', data: { url: d.url || '/' },
  }));
});

// Tap: bring an open app window to the right page, or open one.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data && e.notification.data.url || '/', self.location.origin);
  if (url.origin !== self.location.origin) return;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const family = url.pathname.startsWith('/family');
    const w = wins.find(c => new URL(c.url).pathname.startsWith('/family') === family);
    if (w) { await w.focus(); return w.navigate(url.href).catch(() => {}); }
    return self.clients.openWindow(url.href);
  })());
});
