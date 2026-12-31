// Rides kept on the phone: the whole planned route (line, turns, fuel plan,
// stops, Iron Butt schedule) in the browser's database, and the map around it
// in the service worker's cache (public/sw.js). With both, a ride needs no
// network. Browser only.

type LonLat = [number, number];

export type OfflineRide = {
  id: string;
  name: string;
  savedAt: string;
  km: number;
  hours: number;
  mapMb: number; // size of the map downloaded for it, 0 when that failed
  // the route with everything the ride screen uses, and the choices behind it
  route: object;
  choices: Record<string, unknown>;
};
export type OfflineSummary = Omit<OfflineRide, 'route' | 'choices'>;

const DB = 'motonav-offline';
const STORE = 'rides';

const db = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE, { keyPath: 'id' });
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });

const run = async <T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>) => {
  const d = await db();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = work(d.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    d.close();
  }
};

export const offlineRides = async (): Promise<OfflineSummary[]> => {
  try {
    const all = await run<OfflineRide[]>('readonly', (s) => s.getAll());
    return all.map(({ route: _r, choices: _c, ...rest }) => rest).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  } catch {
    return []; // private window, or no database: nothing kept
  }
};
export const offlineRide = (id: string) => run<OfflineRide | undefined>('readonly', (s) => s.get(id));
export const keepRide = (ride: OfflineRide) => run('readwrite', (s) => s.put(ride));
export const dropRide = async (id: string) => {
  await run('readwrite', (s) => s.delete(id));
  // tiles are shared between rides, so the ride map goes only when the last offline ride does
  if (!(await offlineRides()).length) await caches?.delete('motonav-ride-map').catch(() => false);
};

// True when the service worker is in charge of this page: only then does a
// download stay on the phone.
export const canKeepMaps = () => typeof navigator !== 'undefined' && !!navigator.serviceWorker?.controller;

// --- the map along a route ---

const STYLE = 'https://tiles.openfreemap.org/styles/liberty';

const tileOf = (p: LonLat, z: number): [number, number] => {
  const n = 2 ** z;
  const lat = (p[1] * Math.PI) / 180;
  return [Math.floor(((p[0] + 180) / 360) * n), Math.floor(((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * n)];
};

// Every map tile the ride can show: the tiles the line crosses and the ones
// beside them, at every zoom. At the deepest zoom that is a strip 2 to 4 km
// wide; the tilted ride views look further, and get the coarser zooms there.
export function routeTiles(coords: LonLat[], maxZoom: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let z = 0; z <= maxZoom; z++) {
    const n = 2 ** z;
    const seen = new Set<number>();
    let last = -1;
    for (const p of coords) {
      const [x, y] = tileOf(p, z);
      if (x * n + y === last) continue;
      last = x * n + y;
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++) {
          const tx = (x + dx + n) % n;
          const ty = y + dy;
          if (ty < 0 || ty >= n || seen.has(tx * n + ty)) continue;
          seen.add(tx * n + ty);
          out.push([z, tx, ty]);
        }
    }
  }
  return out;
}

export type MapProgress = { done: number; total: number; mb: number };

// Fetches the map for a route through the service worker, which keeps what
// passes. Returns the megabytes fetched. Tiles that fail are skipped: a hole
// in the map is better than no ride.
// `?motonav=ride` tells the service worker to keep it in the ride cache, which is never trimmed (public/sw.js).
const forRide = (u: string) => `${u}${u.includes('?') ? '&' : '?'}motonav=ride`;

export async function downloadMap(coords: LonLat[], onProgress: (p: MapProgress) => void, signal: AbortSignal): Promise<number> {
  // ask the browser not to clear the downloaded map when the phone runs short of room
  await navigator.storage?.persist?.().catch(() => false);
  const style = await (await fetch(forRide(STYLE), { signal })).json();
  const urls: string[] = [];
  for (const src of Object.values(style.sources ?? {}) as { url?: string; tiles?: string[]; maxzoom?: number }[]) {
    const info = src.url ? await (await fetch(forRide(src.url), { signal })).json() : src;
    const template: string | undefined = info.tiles?.[0];
    if (!template) continue;
    for (const [z, x, y] of routeTiles(coords, Math.min(info.maxzoom ?? src.maxzoom ?? 14, 14)))
      urls.push(template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y)));
  }
  // the fonts of the style, Latin ranges, and the map icons
  const fonts = new Set<string>();
  for (const layer of style.layers ?? []) {
    const f = layer.layout?.['text-font'];
    if (Array.isArray(f) && f.every((x: unknown) => typeof x === 'string')) fonts.add(f.join(','));
  }
  if (typeof style.glyphs === 'string')
    for (const f of fonts)
      for (const range of ['0-255', '256-511', '8192-8447'])
        urls.push(style.glyphs.replace('{fontstack}', encodeURIComponent(f)).replace('{range}', range));
  if (typeof style.sprite === 'string') for (const ext of ['.json', '.png', '@2x.json', '@2x.png']) urls.push(style.sprite + ext);

  let done = 0;
  let bytes = 0;
  let next = 0;
  const worker = async () => {
    while (next < urls.length && !signal.aborted) {
      const url = urls[next++];
      try {
        const res = await fetch(forRide(url), { signal });
        if (res.ok) bytes += (await res.arrayBuffer()).byteLength;
      } catch {
        /* skipped */
      }
      done++;
      if (done % 20 === 0 || done === urls.length) onProgress({ done, total: urls.length, mb: bytes / 1e6 });
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
  return bytes / 1e6;
}

// Sign-out on this phone: the rides kept for riding without a connection and the ride in
// progress go, so the next person at a shared phone or PC does not find them. Bikes and
// settings stay (they are not about where anyone lives or rides), and so do recorded rides
// still waiting to be sent. Never throws, never waits long.
export function clearLocalRides(): Promise<void> {
  const drop = (name: string) =>
    new Promise<void>((done) => {
      try {
        const r = indexedDB.deleteDatabase(name);
        r.onsuccess = r.onerror = r.onblocked = () => done();
      } catch {
        done();
      }
    });
  const dropMap = () => (typeof caches === 'undefined' ? Promise.resolve() : caches.delete('motonav-ride-map').then(() => {}, () => {}));
  return Promise.race([Promise.all([drop(DB), drop('motonav-ride'), dropMap()]).then(() => {}), new Promise<void>((done) => setTimeout(done, 1500))]);
}
