/* Dhvaj Portal service worker: alerts when the portal is not open, and the
 * offline page.
 *
 * The API pushes { kind, taskId, title, body, urgent, url, ring } (encrypted
 * by Web Push). If the portal is open and in front of the person, the page's
 * own full-screen alert (or the bell) already has it; otherwise this shows a
 * system notification — with the device's sound — that stays up for an urgent
 * task and opens it when clicked. Chat messages, assigned work, approvals and
 * reminders come the same way, with taskId as the key a newer one replaces.
 */
const SHELL = 'dhvaj-offline-v1';

/* The only thing kept on the device is the "You are offline" page: no client
 * data, no API answers and no screens, so a lost phone holds no records. */
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.add(new Request('/offline.html', { cache: 'reload' })))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});
self.addEventListener('activate', (event) =>
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  ),
);

/* Opening a screen with no connection shows that page. Everything else goes
 * to the network untouched. */
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(
    fetch(event.request).catch(() =>
      caches.match('/offline.html').then((page) => page || Response.error()),
    ),
  );
});

/* One notification per thing: a newer one with the same tag replaces it. */
const TAGS = { 'timesheet.reminder': 'timesheet-', 'chat.message': 'chat-' };
/* iPhones and iPads cancel a device's alerts when one arrives and nothing is
 * shown, so there it is shown even with the portal open. */
const MUST_SHOW =
  /iPhone|iPad|Macintosh/.test(self.navigator.userAgent) &&
  !/Chrome|Firefox/.test(self.navigator.userAgent);
const isQuickTask = (kind) => String(kind || '').startsWith('quick_task');

self.addEventListener('push', (event) => {
  let a = null;
  try {
    a = event.data ? event.data.json() : null;
  } catch {
    a = null;
  }
  if (!a || !a.taskId) return;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      const inFront = wins.some((w) => w.visibilityState === 'visible' && w.focused);
      if (inFront && !MUST_SHOW) return undefined;
      return self.registration.showNotification(a.title || 'Dhvaj Portal', {
        body: a.body || '',
        // A newer one replaces it, and sounds again.
        tag: (TAGS[a.kind] || (isQuickTask(a.kind) ? 'quick-task-' : 'work-')) + a.taskId,
        renotify: true,
        requireInteraction: !!a.urgent,
        vibrate: a.urgent ? [400, 150, 400, 150, 400] : [200],
        timestamp: a.at ? Date.parse(a.at) : Date.now(),
        icon: '/icons/icon-192.png',
        badge: '/icons/badge-96.png',
        data: { url: a.url || (isQuickTask(a.kind) ? '/quick-tasks' : '/') },
      });
    }),
  );
});

// The open portal moves to the screen itself (lib/notification-open.tsx), so nothing
// typed is lost. A page that does not answer, such as one from before this, is loaded there.
function openIn(win, url) {
  return new Promise((done) => {
    const line = new MessageChannel();
    const late = setTimeout(
      () => done('navigate' in win ? win.navigate(url.href).catch(() => undefined) : undefined),
      1500,
    );
    line.port1.onmessage = () => {
      clearTimeout(late);
      done(undefined);
    };
    win.postMessage({ type: 'open', url: url.pathname + url.search + url.hash }, [line.port2]);
  });
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(
    (event.notification.data && event.notification.data.url) || '/',
    self.location.origin,
  );
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      const same = wins.find((w) => new URL(w.url).origin === url.origin);
      if (same) {
        return same.focus().then((w) => openIn(w || same, url));
      }
      return self.clients.openWindow(url.href);
    }),
  );
});
