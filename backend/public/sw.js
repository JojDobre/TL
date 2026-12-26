/* =====================================================================
   TIFO.SK — Service Worker
   - Web Push: prijíma push správy a zobrazuje notifikácie
   - notificationclick: otvorí/zaostrí správnu URL
   - Inštalovateľnosť (PWA): minimálny offline fallback pre navigácie
   Scope: '/' (súbor je servovaný z /sw.js cez express.static)
   ===================================================================== */

importScripts('/js/app-routes.js');

const CACHE = 'tifo-shell-v5';
const APP_FLAG = 'tifo-app';   // značka „používa sa tu appka" (zapisuje js/app.js)

// Minimálny „app shell": statické assety, ktoré chceme mať k dispozícii aj
// offline. Zámerne malý zoznam — appka je server-rendered (EJS), takže offline
// nemá zmysel cachovať HTML stránky, len základnú kostru a ikony.
const SHELL = [
  '/offline.html',
  '/css/tokens.css',
  '/css/components.css',
  '/css/enhance.css',
  '/js/push.js',
  '/js/install.js',
  '/js/enhance.js',
  '/branding/identity/favicon-192.png',
  '/site.webmanifest',
];

// ---- INSTALL: predcachuj shell (chyby jednotlivých assetov neblokujú install) ----
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => Promise.allSettled(SHELL.map((u) => cache.add(u))))
      .then(() => self.skipWaiting())
  );
});

// ---- ACTIVATE: vyčisti staré verzie cache ----
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== APP_FLAG).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// ---- FETCH ----
// Stratégia:
//   • statické assety (/css, /js, /branding) → cache-first (rýchlosť, offline)
//   • navigácie (HTML) → network-first, offline fallback na cachovaný / (ak je)
//   • API a všetko ostatné → nechaj prejsť na sieť (žiadne cachovanie)
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // cudzie domény nechaj tak

  // API nikdy necachuj
  if (url.pathname.startsWith('/api/')) return;

  const isAsset = /^\/(css|js|branding)\//.test(url.pathname)
    || url.pathname === '/site.webmanifest'
    || url.pathname === '/favicon.ico';

  if (isAsset) {
    event.respondWith(
      caches.match(req).then((cached) => cached || fetch(req).then((res) => {
        // opportunisticky dopĺňaj cache
        if (!res || !res.ok) return res;
        const copy = res.clone();
        caches.open(CACHE).then(async (c) => {
          // Assety sú verzované (?v=<deploy>). Staré verzie toho istého súboru
          // zmaž, aby cache po každom nasadení nerástla donekonečna.
          if (url.search) {
            const keys = await c.keys();
            await Promise.all(keys
              .filter((k) => { const u = new URL(k.url); return u.pathname === url.pathname && u.search !== url.search; })
              .map((k) => c.delete(k)));
          }
          await c.put(req, copy);
        }).catch(() => {});
        return res;
      }).catch(() => cached))
    );
    return;
  }

  // navigácie: network-first, offline fallback na peknú offline stránku
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(function () {
        return caches.match('/offline.html').then(function (off) {
          return off || Response.error();
        });
      })
    );
    return;
  }
});

// ---- PUSH: zobraz notifikáciu ----
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { title: 'tifo.sk', body: event.data ? event.data.text() : '' };
  }

  const title = data.title || 'tifo.sk';
  const options = {
    body: data.body || '',
    icon: '/branding/identity/favicon-192.png',
    badge: '/branding/identity/favicon-192.png',
    tag: data.tag || undefined,        // rovnaký tag → notifikácia sa nahradí, nie zdvojí
    renotify: !!data.tag,
    data: { url: data.url || '/notifications' },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

// ---- NOTIFICATIONCLICK: otvor/zaostri správnu stránku ----
// Odkazy v notifikáciách sú webové (/rounds/5). Kto používa appku, musí skončiť
// na obrazovke appky — nové okno by inak nevedelo, že je appka, a ukázalo web.
const APP_FLAG_DAYS = 30;
async function usesApp() {
  try {
    const hit = await (await caches.open(APP_FLAG)).match('/__app');
    return !!hit && Date.now() - Number(await hit.text()) < APP_FLAG_DAYS * 864e5;
  } catch (e) { return false; }
}

async function openTarget(url) {
  const windows = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
    .filter((c) => new URL(c.url).origin === self.location.origin);
  const appWindow = windows.find((c) => new URL(c.url).pathname.startsWith('/app'));
  let target = url;
  let client = windows[0];
  if (appWindow || await usesApp()) {
    target = self.tifoAppUrl(url) || (url.startsWith('/') && !url.startsWith('/app')
      ? url.replace(/^([^?#]*)(\?([^#]*))?/, (m, p, q, rest) => p + '?' + (rest ? rest + '&' : '') + 'source=app')
      : url);
    client = appWindow;   // cudziu webovú kartu v Chrome na appku nemeň
  }
  if (client) {
    try {
      // okno, ktoré tento SW nespravuje, sa presmerovať nedá → otvor nové
      const moved = await client.navigate(target);
      return await (moved || client).focus();
    } catch (e) { /* pokračuj novým oknom */ }
  }
  return self.clients.openWindow(target);
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(openTarget((event.notification.data && event.notification.data.url) || '/notifications'));
});
