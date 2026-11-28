// Shows team push notifications even when the dashboard tab is closed.
self.addEventListener('push', (event) => {
  let msg = {};
  try { const p = event.data.json(); msg = p.data || p; } catch (e) { msg = { title: 'Mooneye', body: event.data && event.data.text() }; }
  event.waitUntil(self.registration.showNotification(msg.title || 'Mooneye event', {
    body: msg.body || '',
    icon: '/icon.png',
    badge: '/icon.png',
    data: { link: msg.link || '/dashboard.html' },
    tag: (msg.title || '') + (msg.body || ''),
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const link = (event.notification.data && event.notification.data.link) || '/dashboard.html';
  event.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if (c.url.includes('/dashboard.html') && 'focus' in c) return c.focus();
    return clients.openWindow(link);
  }));
});
