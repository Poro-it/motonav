// MotoNav service worker: keeps the app and the map on the phone so a planned
// ride works with no network.
//
//  - the app's own files: kept after the first load, served from the phone
//  - the page itself: from the network when it answers within 3 s, else the copy
//  - map tiles: from the phone when it has them, else the network (and kept).
//    Tiles fetched for an offline ride (address ending ?motonav=ride) go to a cache of their own
//    that is never trimmed; tiles of browsing are kept up to BROWSED_MAX, the oldest dropped first.
//  - map style, fonts and icons: the copy at once, refreshed in the background
//  - /api: never touched; the app deals with being offline itself
//
// Bump VERSION when this file's behaviour changes: old app copies are dropped.
// The map cache has its own name and survives updates.
const VERSION = 'v3';
const APP = `motonav-app-${VERSION}`;
const MAP = 'motonav-map';
const RIDE = 'motonav-ride-map';
const BROWSED_MAX = 4000; // about 100 MB of vector tiles
const TILE_HOST = 'tiles.openfreemap.org';
const SHELL = '/app'; // the app's page; '/' is the public front page

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(APP)
      .then((c) => c.add(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then(async (keys) => {
        await Promise.all(keys.filter((k) => k.startsWith('motonav-app-') && k !== APP).map((k) => caches.delete(k)));
        // Before v3 ride tiles and browsed tiles shared one cache: it is copied into the ride
        // cache once, so a ride downloaded earlier keeps its map when browsing gets trimmed.
        if (keys.includes(MAP) && !keys.includes(RIDE)) {
          const from = await caches.open(MAP);
          const to = await caches.open(RIDE);
          for (const req of await from.keys()) {
            const res = await from.match(req);
            if (res) await to.put(req, res).catch(() => {});
          }
        }
      })
      .then(() => self.clients.claim()),
  );
});

// The page tells which of its files it loaded before this worker took over.
self.addEventListener('message', (e) => {
  const urls = e.data?.type === 'keep' && Array.isArray(e.data.urls) ? e.data.urls : null;
  if (!urls) return;
  e.waitUntil(
    caches.open(APP).then((c) =>
      Promise.all(
        urls
          .filter((u) => typeof u === 'string' && new URL(u).origin === self.location.origin)
          .map(async (u) => {
            if (!(await c.match(u))) await c.add(u).catch(() => {});
          }),
      ),
    ),
  );
});

// The tile server puts its data version in every tile address, and that
// changes weekly. A tile is kept under an address without it, so last week's
// download still answers.
const tileKey = (url) => {
  const m = url.pathname.match(/\/(\d+)\/(\d+)\/(\d+)\.(pbf|png)$/);
  return m && `https://${TILE_HOST}/kept/${m[4]}/${m[1]}/${m[2]}/${m[3]}`;
};

let putsSinceTrim = 0;
const trimBrowsed = async () => {
  const c = await caches.open(MAP);
  const keys = await c.keys(); // oldest first
  for (const k of keys.slice(0, Math.max(0, keys.length - BROWSED_MAX))) await c.delete(k);
};

const keep = async (cacheName, key, res) => {
  if (res.ok) await (await caches.open(cacheName)).put(key, res.clone()).catch(() => {}); // storage full: go on without
  if (res.ok && cacheName === MAP && ++putsSinceTrim >= 200) {
    putsSinceTrim = 0;
    trimBrowsed().catch(() => {});
  }
  return res;
};

const fromPhoneFirst = async (cacheName, key, req) => {
  const hit = (cacheName === MAP && (await caches.match(key, { cacheName: RIDE }))) || (await caches.match(key, { cacheName }));
  return hit ?? keep(cacheName, key, await fetch(req));
};

const copyThenRefresh = async (cacheName, req) => {
  const hit = (await caches.match(req, { cacheName })) || (cacheName === MAP && (await caches.match(req, { cacheName: RIDE })));
  const fresh = fetch(req).then((res) => keep(cacheName, req, res));
  if (!hit) return fresh;
  fresh.catch(() => {});
  return hit;
};

const page = async (req) => {
  try {
    const res = await fetch(req, { signal: AbortSignal.timeout(3000) });
    if (res.ok && new URL(req.url).pathname === SHELL) await keep(APP, SHELL, res);
    return res;
  } catch {
    // no network: whatever page was asked for, the app is what works
    return (await caches.match(SHELL, { cacheName: APP })) ?? Response.error();
  }
};

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname === TILE_HOST) {
    const ride = url.searchParams.get('motonav') === 'ride';
    if (ride) {
      // a ride download: kept in the ride cache, fetched without the marker
      url.searchParams.delete('motonav');
      const plain = new Request(url.href, { mode: 'cors', credentials: 'omit' });
      const key = tileKey(url);
      e.respondWith(key ? fromPhoneFirst(RIDE, key, plain) : copyThenRefresh(RIDE, plain));
      return;
    }
    const key = tileKey(url);
    e.respondWith(key ? fromPhoneFirst(MAP, key, req) : copyThenRefresh(MAP, req));
    return;
  }
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (req.mode === 'navigate') e.respondWith(page(req));
  else if (/^\/(_next\/static|maplibre)\//.test(url.pathname) || /\.(png|svg|webmanifest)$/.test(url.pathname)) e.respondWith(fromPhoneFirst(APP, req, req));
});
