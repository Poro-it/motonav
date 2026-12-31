// Recording a ride: where the rider really went, how fast and how high, to
// play back afterwards. Points are collected on the phone, so it needs no
// network; the finished ride goes to the rider's account. Browser only.
import { metres, type LonLat } from './nav';

// One point is five numbers in a flat list: lon, lat, seconds from the start,
// km/h, height in metres (NO_HEIGHT when the phone gave none).
export const STRIDE = 5;
export const NO_HEIGHT = -1000;

export type RecSummary = {
  id: string;
  name: string;
  startedAt: string;
  endedAt: string;
  km: number;
  seconds: number; // from the first point to the last
  movingS: number;
  maxKmh: number;
  avgKmh: number; // while moving
  test?: boolean; // a test ride, played without GPS: stays on this phone
  sent?: boolean; // on the account
  planned?: boolean; // not recorded: a planned route the rider marked as ridden when taking its GPX
  counted?: boolean; // for a planned one: counts in the ridden roads (the rider can untick it)
};
export type Recording = RecSummary & { pts: number[] };

type Fix = { p: LonLat; s: number; kmh: number; ele: number };
type Live = {
  id: string;
  name: string;
  test: boolean;
  startMs: number;
  pts: number[];
  km: number;
  movingS: number;
  maxKmh: number;
};

const DB = 'motonav-log';
const LIVE = 'live'; // the recording under way, key 'now'
const DONE = 'done'; // finished rides, by id

const db = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore(LIVE);
      open.result.createObjectStore(DONE);
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });

const run = async <T>(store: string, mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>) => {
  const d = await db();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = work(d.transaction(store, mode).objectStore(store));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    d.close();
  }
};
const quiet = <T>(p: Promise<T>) => p.catch(() => undefined);

// --- the recording under way ---

let live: Live | null = null;
let kept: Fix | null = null; // the last point written
let held: Fix | null = null; // the newest point, not written yet: dropped when the next one shows it lay on a straight
let passed: LonLat[] = []; // every point dropped since the last written one: a new straight must run near them all
let lastAt = 0;
let lastPos: LonLat | null = null;
let savedAt = 0;

const KEEP_M = 8; // closer to the last point than this is standing still
const STRAIGHT_M = 2; // a held point this near the straight line carries nothing
const STRAIGHT_KMH = 5;
const STRAIGHT_S = 15;
const MAX_ACCURACY_M = 50;
const SAVE_MS = 20000;

const write = (f: Fix) => live!.pts.push(+f.p[0].toFixed(6), +f.p[1].toFixed(6), Math.round(f.s), Math.round(f.kmh), Math.round(f.ele));

// How far `b` lies from the straight line a–c, in metres.
function offLine(a: LonLat, b: LonLat, c: LonLat) {
  const k = Math.cos((b[1] * Math.PI) / 180) * 111320;
  const ax = (a[0] - b[0]) * k;
  const ay = (a[1] - b[1]) * 110570;
  const cx = (c[0] - b[0]) * k;
  const cy = (c[1] - b[1]) * 110570;
  const len = Math.hypot(cx - ax, cy - ay);
  return len < 0.5 ? Math.hypot(ax, ay) : Math.abs(ax * cy - ay * cx) / len;
}

export const recordingNow = () => !!live;
export const recordedSoFar = () => (live ? { km: live.km, seconds: (Date.now() - live.startMs) / 1000 } : null);

export function beginRecording(name: string, test: boolean) {
  if (live) return;
  live = { id: Math.random().toString(36).slice(2, 12).padEnd(10, '0'), name, test, startMs: Date.now(), pts: [], km: 0, movingS: 0, maxKmh: 0 };
  kept = held = lastPos = null;
  passed = [];
  lastAt = savedAt = 0;
}

// One position from the phone (or from a test ride). `speedMs` and `ele` are
// null when the phone does not give them.
export function recordPoint(p: LonLat, speedMs: number | null, ele: number | null, accuracyM: number, at = Date.now()) {
  if (!live || accuracyM > MAX_ACCURACY_M) return;
  const dt = lastAt ? (at - lastAt) / 1000 : 0;
  const moved = lastPos ? metres(lastPos, p) : 0;
  // no speed from the phone: taken from the last two positions
  const kmh = Math.min(399, Math.max(0, speedMs != null ? speedMs * 3.6 : dt > 0.2 ? (moved / dt) * 3.6 : 0));
  if (dt > 0 && dt < 30 && kmh >= 3) live.movingS += dt;
  lastAt = at;
  lastPos = p;
  const f: Fix = { p, s: (at - live.startMs) / 1000, kmh, ele: ele ?? NO_HEIGHT };
  if (!kept) {
    write(f);
    kept = f;
  } else if (metres(kept.p, p) >= KEEP_M) {
    if (held) {
      passed.push(held.p);
      const from = kept.p;
      if (passed.some((q) => offLine(from, q, p) > STRAIGHT_M) || Math.abs(held.kmh - kept.kmh) > STRAIGHT_KMH || f.s - kept.s > STRAIGHT_S) {
        live.km += metres(kept.p, held.p) / 1000;
        write(held);
        kept = held;
        passed = [];
      }
    }
    held = f;
  }
  if (kmh > live.maxKmh) live.maxKmh = kmh;
  if (at - savedAt > SAVE_MS) {
    savedAt = at;
    // a crash or a closed tab loses at most the last seconds
    void quiet(run(LIVE, 'readwrite', (s) => s.put(live, 'now')));
  }
}

function finished(l: Live): Recording | null {
  const n = l.pts.length / STRIDE;
  if (n < 2 || l.km < 0.2) return null;
  const seconds = l.pts[(n - 1) * STRIDE + 2];
  const movingS = Math.min(seconds, Math.round(l.movingS));
  return {
    id: l.id,
    name: l.name,
    startedAt: new Date(l.startMs).toISOString(),
    endedAt: new Date(l.startMs + seconds * 1000).toISOString(),
    km: Math.round(l.km * 100) / 100,
    seconds,
    movingS,
    maxKmh: Math.round(l.maxKmh),
    avgKmh: movingS > 0 ? Math.round((l.km / movingS) * 3600) : 0,
    test: l.test,
    pts: l.pts,
  };
}

async function keep(rec: Recording) {
  await quiet(run(DONE, 'readwrite', (s) => s.put(rec, rec.id)));
  await quiet(run(LIVE, 'readwrite', (s) => s.delete('now')));
  await sendRecording(rec);
}

// Ends the recording. Null when there was too little to keep (under 200 m).
export async function endRecording(): Promise<Recording | null> {
  const l = live;
  if (!l) return null;
  if (held && kept) {
    l.km += metres(kept.p, held.p) / 1000;
    write(held);
  }
  live = kept = held = null;
  const rec = finished(l);
  if (rec) await keep(rec);
  else await quiet(run(LIVE, 'readwrite', (s) => s.delete('now')));
  return rec;
}

async function sendRecording(rec: Recording) {
  if (rec.test || rec.sent) return;
  try {
    const { test: _t, sent: _s, ...body } = rec;
    const res = await fetch('/api/rides', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
    if (res.ok) await quiet(run(DONE, 'readwrite', (s) => s.put({ ...rec, sent: true }, rec.id)));
  } catch {
    /* no network: it goes up the next time the app opens */
  }
}

const summary = ({ pts: _pts, ...rest }: Recording): RecSummary => rest;
const local = async () => ((await quiet(run<Recording[]>(DONE, 'readonly', (s) => s.getAll()))) ?? []) as Recording[];

// On opening the app: a recording cut short by a crash is finished from what
// was saved, and rides not yet on the account are sent.
export async function settleRecordings() {
  if (!live) {
    const cut = (await quiet(run<Live | undefined>(LIVE, 'readonly', (s) => s.get('now')))) as Live | undefined;
    const rec = cut?.pts ? finished(cut) : null;
    if (rec) await keep(rec);
    else if (cut) await quiet(run(LIVE, 'readwrite', (s) => s.delete('now')));
  }
  for (const rec of await local()) await sendRecording(rec);
}

// Every recorded ride, newest first: the account's and this phone's.
export async function listRecordings(): Promise<RecSummary[]> {
  const mine = (await local()).map(summary);
  let theirs: RecSummary[] = [];
  try {
    const res = await fetch('/api/rides', { signal: AbortSignal.timeout(20000) });
    if (res.ok) theirs = ((await res.json()).rides as RecSummary[]).map((r) => ({ ...r, sent: true }));
  } catch {
    /* no network: this phone's rides only */
  }
  const ids = new Set(theirs.map((r) => r.id));
  return [...theirs, ...mine.filter((r) => !ids.has(r.id))].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export async function getRecording(id: string): Promise<Recording | null> {
  const here = (await quiet(run<Recording | undefined>(DONE, 'readonly', (s) => s.get(id)))) as Recording | undefined;
  if (here) return here;
  try {
    const res = await fetch(`/api/rides?id=${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(30000) });
    return res.ok ? ((await res.json()) as Recording) : null;
  } catch {
    return null;
  }
}

// A planned route kept as ridden (taken as GPX with "Count as ridden" on): it goes
// straight to the account as a ride at the route's own pace, so it can also be played back.
export async function keepAsRidden(name: string, coords: LonLat[], km: number, hours: number): Promise<boolean> {
  if (coords.length < 2 || !(km > 0)) return false;
  const kmh = hours > 0 ? km / hours : 60;
  const pts: number[] = [];
  let along = 0;
  coords.forEach((p, n) => {
    if (n) along += metres(coords[n - 1], p);
    pts.push(p[0], p[1], Math.round(along / 1000 / kmh * 3600), Math.round(kmh), NO_HEIGHT);
  });
  const now = new Date().toISOString();
  const id = Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => (b % 36).toString(36)).join('');
  try {
    const res = await fetch('/api/rides', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(60000),
      body: JSON.stringify({ id, name, startedAt: now, endedAt: now, km, seconds: Math.round(hours * 3600), movingS: Math.round(hours * 3600), maxKmh: Math.round(kmh), avgKmh: Math.round(kmh), planned: true, counted: true, pts }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// A planned route kept as ridden: counted in the ridden roads, or not.
export async function setCounted(id: string, counted: boolean): Promise<boolean> {
  try {
    const res = await fetch(`/api/rides?id=${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ counted }), signal: AbortSignal.timeout(20000) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function dropRecording(id: string) {
  await quiet(run(DONE, 'readwrite', (s) => s.delete(id)));
  await quiet(fetch(`/api/rides?id=${encodeURIComponent(id)}`, { method: 'DELETE', signal: AbortSignal.timeout(20000) }));
}

// --- playing back ---

export const pointCount = (rec: Recording) => rec.pts.length / STRIDE;
export const pointOf = (rec: Recording, i: number) => ({
  p: [rec.pts[i * STRIDE], rec.pts[i * STRIDE + 1]] as LonLat,
  s: rec.pts[i * STRIDE + 2],
  kmh: rec.pts[i * STRIDE + 3],
  ele: rec.pts[i * STRIDE + 4],
});

// Where the rider was `s` seconds into the ride, between the two points around it.
export function recordingAt(rec: Recording, s: number) {
  const n = pointCount(rec);
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (rec.pts[mid * STRIDE + 2] <= s) lo = mid;
    else hi = mid;
  }
  const a = pointOf(rec, lo);
  const b = pointOf(rec, hi);
  const f = b.s > a.s ? Math.min(1, Math.max(0, (s - a.s) / (b.s - a.s))) : 0;
  // a long gap between points is a stop: standing at the first of them
  const stopped = b.s - a.s > 60;
  return {
    p: [a.p[0] + (b.p[0] - a.p[0]) * f, a.p[1] + (b.p[1] - a.p[1]) * f] as LonLat,
    kmh: stopped ? 0 : Math.round(a.kmh + (b.kmh - a.kmh) * f),
    ele: a.ele === NO_HEIGHT || b.ele === NO_HEIGHT ? null : Math.round(a.ele + (b.ele - a.ele) * f),
  };
}

// The line in pieces of one speed band each, for colouring it by speed.
export const SPEED_BANDS = [30, 60, 90, 120]; // km/h: upper edges; faster is the last band
export function speedPieces(rec: Recording): { band: number; line: LonLat[] }[] {
  const out: { band: number; line: LonLat[] }[] = [];
  const n = pointCount(rec);
  for (let i = 1; i < n; i++) {
    const a = pointOf(rec, i - 1);
    const b = pointOf(rec, i);
    const kmh = (a.kmh + b.kmh) / 2;
    let band = SPEED_BANDS.findIndex((edge) => kmh < edge);
    if (band < 0) band = SPEED_BANDS.length;
    const last = out[out.length - 1];
    if (last && last.band === band) last.line.push(b.p);
    else out.push({ band, line: [a.p, b.p] });
  }
  return out;
}

const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

// The ride as a GPX track, with time, height and speed.
export function recordingGpx(rec: Recording) {
  const start = new Date(rec.startedAt).getTime();
  const rows: string[] = [];
  for (let i = 0; i < pointCount(rec); i++) {
    const q = pointOf(rec, i);
    rows.push(
      `<trkpt lat="${q.p[1]}" lon="${q.p[0]}">${q.ele === NO_HEIGHT ? '' : `<ele>${q.ele}</ele>`}<time>${new Date(start + q.s * 1000).toISOString()}</time><extensions><speed>${(q.kmh / 3.6).toFixed(1)}</speed></extensions></trkpt>`,
    );
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="MotoNav" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${esc(rec.name)}</name><trkseg>\n${rows.join('\n')}\n</trkseg></trk></gpx>\n`;
}
