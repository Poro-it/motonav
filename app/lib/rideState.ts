// The ride in progress, kept so it can be stopped for the night and continued:
// the line being followed with everything the ride screen uses, and how far
// along it the rider is. On the phone it lives in the browser's database, so
// it needs no network; a copy goes to the rider's account for another phone
// or a cleared browser. Browser only.

export type RideLine = {
  name: string;
  km: number;
  route: object;
  // mode, start, destination, sliders: what the planner screen shows for it
  choices: Record<string, unknown>;
};
export type RideProgress = {
  savedAt: string;
  alongKm: number; // ridden along the line
  usedKm: number; // ridden on this tank
  test: boolean; // a test ride, played without GPS
};
export type RideState = RideLine & RideProgress;

const DB = 'motonav-ride';
const STORE = 'state';

const db = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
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

const send = (method: string, body?: unknown) =>
  fetch('/api/ride', {
    method,
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20000),
  }).catch(() => null); // no connection: the phone's own copy is the one that counts

// The line is large and changes only at the start and on a reroute; the
// progress is small and written often. So they are kept apart.
export async function keepLine(line: RideLine, progress: RideProgress, account = true) {
  await run('readwrite', (s) => s.put(line, 'line')).catch(() => {});
  await run('readwrite', (s) => s.put(progress, 'progress')).catch(() => {});
  if (account) void send('PUT', { line, progress });
}
export async function keepProgress(progress: RideProgress, account = false) {
  await run('readwrite', (s) => s.put(progress, 'progress')).catch(() => {});
  if (account) void send('PUT', { progress });
}

const whole = (line: unknown, progress: unknown): RideState | null => {
  const l = line as RideLine | undefined;
  const p = progress as RideProgress | undefined;
  const coords = (l?.route as { coords?: unknown[] } | undefined)?.coords;
  if (!l || !p || !Array.isArray(coords) || coords.length < 2 || typeof p.alongKm !== 'number') return null;
  return { ...l, ...p };
};

// The unfinished ride: the phone's copy, or the account's when the phone has none.
export async function keptRide(): Promise<RideState | null> {
  try {
    const here = whole(await run('readonly', (s) => s.get('line')), await run('readonly', (s) => s.get('progress')));
    if (here) return here;
  } catch {
    /* private window, or no database */
  }
  const res = await send('GET');
  if (!res?.ok) return null;
  const data = await res.json().catch(() => null);
  return whole(data?.line, data?.progress);
}

export async function forgetRide() {
  await run('readwrite', (s) => s.clear()).catch(() => {});
  void send('DELETE');
}
