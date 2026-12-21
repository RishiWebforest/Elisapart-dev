// GET /sw.js: the service worker (slice 2b, decision D-7: our own small file, no package). It shows
// pushes and reports them received (PS-2), opens a push's page when tapped, and shows the offline page
// (COM-23) when a page cannot load. It caches nothing else: no person's pages are kept on the device
// (shared reception computers). Build step 6, part 4, slice 4d (decision 13 of the time clock plan): it also keeps the
// reception phone's page `/kiosk` and its files, so a reload without network opens the PIN pad. That page holds the
// hotel, the phone's name and the status labels, no person; it is kept only on a device that opened it.
//
// Served by a route, not from public/, so each release is a new worker: the browser notices the
// change and the portal offers "New version available".
import { releaseVersion } from '@elisapart/core';

export const dynamic = 'force-dynamic';

const script = (version: string) => `// Elisapart service worker, release ${version}
const OFFLINE_CACHE = ${JSON.stringify(`elisapart-offline-${version}`)};
const OFFLINE_URL = '/offline';
const KIOSK_CACHE = ${JSON.stringify(`elisapart-kiosk-${version}`)};
const KIOSK_URL = '/kiosk';

// The reception phone's page and the files it loads (scripts, styles, fonts), named in the page.
async function keepKiosk(response) {
  const page = response || (await fetch(KIOSK_URL, { cache: 'reload', credentials: 'same-origin' }));
  if (!page.ok || page.redirected) return;
  const html = await page.clone().text();
  const cache = await caches.open(KIOSK_CACHE);
  await cache.put(KIOSK_URL, page);
  const files = new Set([...html.matchAll(/(?:\\/_next\\/)?(static\\/(?:chunks|css|media)\\/[^"'\\\\\\s)]+\\.(?:js|css|woff2))/g)].map((match) => '/_next/' + match[1]));
  await Promise.all([...files].map((url) => cache.match(url).then((hit) => hit || cache.add(url)).catch(() => undefined)));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(OFFLINE_CACHE);
      const response = await fetch(OFFLINE_URL, { cache: 'reload' });
      if (!response.ok) return;
      const html = await response.clone().text();
      await cache.put(OFFLINE_URL, response);
      // The offline page's stylesheets and fonts, so it looks like the portal without a connection.
      const assets = new Set([...html.matchAll(/(?:href|src)="(\\/_next\\/static\\/[^"]+\\.(?:css|woff2))"/g)].map((match) => match[1]));
      await Promise.all([...assets].map((url) => cache.add(url).catch(() => undefined)));
      // A phone that kept the reception page keeps it across a new release.
      if ((await caches.keys()).some((key) => key.startsWith('elisapart-kiosk-'))) await keepKiosk().catch(() => undefined);
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith('elisapart-offline-') && key !== OFFLINE_CACHE) await caches.delete(key);
        if (key.startsWith('elisapart-kiosk-') && key !== KIOSK_CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

// "Reload" on "New version available": the waiting worker takes over.
self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
  // The reception phone asks once it is controlled: its first load came before the worker.
  if (event.data === 'keep-kiosk') event.waitUntil(keepKiosk().catch(() => undefined));
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  if (request.mode === 'navigate' && new URL(request.url).pathname === KIOSK_URL) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) event.waitUntil(keepKiosk(response.clone()).catch(() => undefined));
          return response;
        })
        .catch(
          async () =>
            (await caches.match(KIOSK_URL, { cacheName: KIOSK_CACHE, ignoreVary: true })) ||
            (await caches.match(OFFLINE_URL, { cacheName: OFFLINE_CACHE })) ||
            Response.error(),
        ),
    );
    return;
  }
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () => (await caches.match(OFFLINE_URL, { cacheName: OFFLINE_CACHE })) || Response.error()));
    return;
  }
  if (new URL(request.url).pathname.startsWith('/_next/static/')) {
    event.respondWith(
      fetch(request).catch(
        async () =>
          (await caches.match(request, { cacheName: OFFLINE_CACHE })) ||
          (await caches.match(request, { cacheName: KIOSK_CACHE })) ||
          Response.error(),
      ),
    );
  }
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const ids = Array.isArray(data.deliveryIds) ? data.deliveryIds : [];
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(data.title || 'Elisapart', {
        body: data.body || '',
        tag: data.tag || undefined,
        icon: '/icons/icon-192.png',
        data: { url: typeof data.url === 'string' ? data.url : '/inbox' },
      }),
      // PS-2: received on the device. A receipt is not activity: it does not keep the session awake.
      ids.length > 0
        ? fetch('/api/v1/push/received', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-activity': 'background' },
            body: JSON.stringify({ deliveryIds: ids }),
          }).catch(() => undefined)
        : undefined,
    ]),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || '/inbox', self.location.origin);
  // Only pages of the portal.
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (open) {
        await open.focus();
        if ('navigate' in open) await open.navigate(target.href);
        return;
      }
      await self.clients.openWindow(target.href);
    })(),
  );
});
`;

export function GET(): Response {
  return new Response(script(releaseVersion()), {
    headers: {
      'content-type': 'text/javascript; charset=utf-8',
      // The browser checks for a new worker on every visit.
      'cache-control': 'no-cache',
    },
  });
}
