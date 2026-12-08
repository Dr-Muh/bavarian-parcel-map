// Service worker: offline app shell + map tile cache.
// Bump VERSION whenever app files change so phones pick up the update.
const VERSION = 'v11';
const APP_CACHE = `app-${VERSION}`;
const OFFLINE_TILES = 'tiles-offline';   // filled by "Save map for offline"; never trimmed
const RUNTIME_TILES = 'tiles-runtime';   // tiles seen while browsing; trimmed
const RUNTIME_MAX = 4000;

const APP_FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/app.js',
  './js/geo.js',
  './js/store.js',
  './js/io.js',
  './js/layers.js',
  './js/finder.js',
  './js/offline.js',
  './js/trace.js',
  './js/flurstueck-check.js',
  './vendor/leaflet/leaflet.js',
  './vendor/leaflet/leaflet.css',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

// cache: 'reload' skips the browser's HTTP cache (GitHub Pages allows 10 min),
// so a new version never gets stored with old files.
const fresh = (f) => new Request(f, { cache: 'reload' });

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(APP_CACHE).then((c) => c.addAll(APP_FILES.map(fresh))).then(() => self.skipWaiting()));
});

// "Check for updates" (More › Settings): download every app file again and
// replace the cached copies only if all of them arrived. Replies true/false.
self.addEventListener('message', (event) => {
  if (event.data !== 'refresh-app') return;
  event.waitUntil((async () => {
    let ok = false;
    try {
      const responses = await Promise.all(APP_FILES.map(async (f) => {
        const res = await fetch(fresh(f));
        if (!res.ok) throw new Error(`${f}: HTTP ${res.status}`);
        return [f, res];
      }));
      const cache = await caches.open(APP_CACHE);
      await Promise.all(responses.map(([f, res]) => cache.put(f, res)));
      ok = true;
    } catch { /* offline: keep the cached app */ }
    event.ports[0]?.postMessage(ok);
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('app-') && key !== APP_CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

function isTile(url) {
  if (url.hostname.endsWith('bayernwolke.de')) return true;
  // map tiles from the WMS use EPSG:3857; parcel tracing and Gemarkung
  // look-ups (trace.js, EPSG:25832) are one-off requests and go straight out
  return url.hostname === 'geoservices.bayern.de' && url.searchParams.get('CRS') !== 'EPSG:25832';
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (isTile(url)) {
    event.respondWith(tile(req));
  } else if (url.origin === self.location.origin) {
    event.respondWith(app(req));
  }
});

async function tile(req) {
  const hit = (await caches.match(req, { cacheName: OFFLINE_TILES, ignoreVary: true }))
    || (await caches.match(req, { cacheName: RUNTIME_TILES, ignoreVary: true }));
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res.ok) {
      const cache = await caches.open(RUNTIME_TILES);
      await cache.put(req, res.clone());
      trimSometimes(cache);
    }
    return res;
  } catch {
    return new Response('', { status: 504, statusText: 'offline' });
  }
}

let putCount = 0;
async function trimSometimes(cache) {
  if (++putCount % 200) return;
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - RUNTIME_MAX; i++) await cache.delete(keys[i]);
}

// App files: serve from cache immediately, refresh in the background.
async function app(req) {
  const cache = await caches.open(APP_CACHE);
  const cached = await cache.match(req, { ignoreSearch: true });
  const network = fetch(req).then((res) => {
    if (res.ok) cache.put(req, res.clone());
    return res;
  }).catch(() => null);
  if (cached) return cached;
  const res = await network;
  return res || (await cache.match('./index.html')) || new Response('offline', { status: 503 });
}
