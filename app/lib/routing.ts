import { AsyncLocalStorage } from 'node:async_hooks';
import { buildCustomModel, type Gravel, type Weights } from './model';
import { nearestGoodRoad, scenicRoadNear, ridingRoadsNear } from './goodRoads';
import { closedFor, COUNTRIES, type Country, type Level } from './mapAccess';

// One routing engine holds every country: a ride can cross any border, and
// the engine reads from disk only the parts of the map a ride touches.
// Which countries a rider may use is set in lib/mapAccess.ts. For a rider who
// may not use a country its roads do not exist: the engine is told so with
// every request.
// GRAPHHOPPER_URL may list several engines holding the same map, separated by
// commas: route calculations are then shared between them (see `engineTurn`).
const ENGINES = (process.env.GRAPHHOPPER_URL ?? 'http://localhost:8989')
  .split(',')
  .map((u) => u.trim().replace(/\/+$/, ''))
  .filter(Boolean);
const ENGINE = ENGINES[0]; // the light questions (nearest road, what the map holds) go to the first
const SHOWN: Record<string, string> = { 'bosnia-herzegovina': 'Bosnia and Herzegovina', macedonia: 'North Macedonia' };
const listed = (names: string[]) => {
  const n = names.map((c) => SHOWN[c] ?? c[0].toUpperCase() + c.slice(1).replace('-', ' '));
  return n.length > 1 ? `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}` : n[0] ?? '';
};

const access = new AsyncLocalStorage<{ closed: Country[]; patient?: boolean; bypassTowns?: boolean; left?: AbortSignal; gaveUp?: boolean; avoid?: [number, number][][]; shun?: Shun; ridden?: Seen | null }>();
// "New roads for me": for the rest of this plan, loops prefer roads not in these lines (the rider's own ridden roads).
export const preferNewRoads = (lines: LonLat[][]) => {
  const store = access.getStore();
  if (store) store.ridden = lines.length ? seenIndex(lines) : null;
};
const riddenSeen = () => access.getStore()?.ridden ?? null;
// For the rest of this plan, routes stay out of these pieces of ground (rings of lon, lat): roads the
// road authority reports as closed (lib/roadEvents.ts). An empty list lifts it again.
export const avoidGround = (rings: [number, number][][]) => {
  const store = access.getStore();
  if (store) store.avoid = rings.slice(0, 20);
};
// True when a search of this plan was stopped at its own time limit: "no route" may then mean "not found in time".
export const searchGaveUp = () => access.getStore()?.gaveUp === true;
// Runs `fn` for a rider of this level: the countries above it are closed.
// `patient`: the rider waits for a plan however long it takes (lib/planJobs.ts).
// `left`: fires when the rider no longer waits for this plan; the engine is
// then not asked anything more for it.
export const withMapAccess = async <T>(level: Level, fn: () => Promise<T>, patient = false, left?: AbortSignal) =>
  access.run({ closed: await closedFor(level), patient, left }, fn);

// An engine works on a few routes at a time; the rest wait their turn here.
// Without this, a busy moment fills the engine's memory with half-done
// searches and every route slows to a crawl (2026-12-10: 87 s for a route
// that takes a third of a second). A wait ends early when the rider has left
// or the plan's time is up; a queue this long means the plan is refused.
//
// Growing: ENGINE_MAX_AT_ONCE is how many routes ONE engine works on at once
// (about its number of processor cores). More riders than that can serve:
// give the engine more cores and raise the number, or start more engines and
// list them in GRAPHHOPPER_URL. A turn goes to the engine with the fewest
// routes in work; one that does not answer is left alone for half a minute.
// Several copies of the app: each keeps its own gate, so each gets its share
// of every engine (APP_COPIES, the number of copies; the long plans are shared
// already, lib/planJobs.ts). A copy never gets less than one place.
const COPIES = Math.max(1, Number(process.env.APP_COPIES) || 1);
const MAX_AT_ONCE = Math.max(1, Math.floor((Number(process.env.ENGINE_MAX_AT_ONCE) || 4) / COPIES));
const MAX_WAITING = Math.max(1, Math.ceil((Number(process.env.ENGINE_MAX_WAITING) || 120 * ENGINES.length) / COPIES));
const DOWN_MS = 30000;
type Gate = { busy: number[]; downUntil: number[]; waiting: ((engine: number) => void)[] };
const gg = globalThis as unknown as { __motonavEngineGate2?: Gate };
const gate = (gg.__motonavEngineGate2 ??= { busy: ENGINES.map(() => 0), downUntil: ENGINES.map(() => 0), waiting: [] });
// The engine with a free place and the fewest routes in work; -1 when none has one.
// An engine that did not answer lately is passed over while another one works
// (a route then waits for a place on that one); with every engine silent they are all tried.
function freeEngine(): number {
  const now = Date.now();
  const allDown = gate.downUntil.every((t) => t > now);
  let best = -1;
  for (let n = 0; n < ENGINES.length; n++) {
    if (gate.busy[n] >= MAX_AT_ONCE || (!allDown && gate.downUntil[n] > now)) continue;
    if (best < 0 || gate.busy[n] < gate.busy[best]) best = n;
  }
  return best;
}
async function engineTurn<T>(stop: AbortSignal, fn: (engine: string) => Promise<T>): Promise<T> {
  stop.throwIfAborted();
  let n = freeEngine();
  if (n >= 0) gate.busy[n]++;
  else {
    if (gate.waiting.length >= MAX_WAITING) throw new Error('ROUTING_BUSY');
    n = await new Promise<number>((resolve, reject) => {
      const go = (engine: number) => {
        stop.removeEventListener('abort', leave);
        resolve(engine); // the place on that engine is already counted
      };
      const leave = () => {
        const at = gate.waiting.indexOf(go);
        if (at >= 0) gate.waiting.splice(at, 1);
        reject(stop.reason);
      };
      gate.waiting.push(go);
      stop.addEventListener('abort', leave, { once: true });
    });
  }
  try {
    const out = await fn(ENGINES[n]);
    gate.downUntil[n] = 0;
    return out;
  } catch (e) {
    if (!stop.aborted) gate.downUntil[n] = Date.now() + DOWN_MS; // it did not answer: others first for a while
    throw e;
  } finally {
    gate.busy[n]--;
    // whoever waits longest gets the place that came free (on this engine, or another when this one went silent)
    for (let free = freeEngine(); free >= 0 && gate.waiting.length; free = freeEngine()) {
      gate.busy[free]++;
      gate.waiting.shift()!(free);
    }
  }
}

// One question to an engine. Not `fetch`: that gives up after five minutes
// without an answer whatever limit it is given, and a very long ride takes
// the engine longer (2026-12-10: a 9,900 km ride without ferries, 5.5 min).
async function askEngine(url: string, body: unknown, stop: AbortSignal): Promise<{ status: number; data: any }> {
  try {
    return await askEngineOnce(url, body, stop);
  } catch (e) {
    // A kept-alive connection the engine had already closed: asked again once
    // on a new one. Anything else is a real failure.
    const code = (e as NodeJS.ErrnoException)?.code;
    if (stop.aborted || (code !== 'ECONNRESET' && code !== 'EPIPE' && (e as Error)?.message !== 'socket hang up')) throw e;
    return askEngineOnce(url, body, stop);
  }
}
async function askEngineOnce(url: string, body: unknown, stop: AbortSignal): Promise<{ status: number; data: any }> {
  const { request } = await (url.startsWith('https:') ? import('node:https') : import('node:http'));
  const text = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) }, signal: stop }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('error', reject);
      res.on('end', () => {
        let data: any = null;
        try {
          data = JSON.parse(Buffer.concat(parts).toString('utf8'));
        } catch {
          /* not JSON: an error page */
        }
        resolve({ status: res.statusCode ?? 0, data });
      });
    });
    req.on('error', reject);
    req.end(text);
  });
}
// The countries closed to the rider this plan is for; outside a plan, every
// country that is not open by default.
const closed = () => access.getStore()?.closed ?? COUNTRIES.filter((c) => !c.open);
const closedRule = () => {
  const list = closed();
  return list.length ? { if: list.map((c) => `country == ${c.code}`).join(' || '), multiply_by: '0' } : null;
};
// For the rest of this plan, routes go round built-up areas where a way round
// exists. An Iron Butt ride asks for it: a town costs a few minutes on paper
// and far more in lights, crossings, traffic and speed traps.
// Roads the rider would rather not ride (on trial, admins). "Avoid", not
// "never": such a road counts as ten times its length, so it is still used
// where there is no other way (an island, the only road up a valley).
export type Shun = { toll?: boolean; ferries?: boolean; motorways?: boolean; main?: boolean };
export const shunRoads = (shun: Shun) => {
  const store = access.getStore();
  if (store) store.shun = shun;
};
const SHUN_RULES: [keyof Shun, string][] = [
  ['toll', 'toll == ALL'],
  ['ferries', 'road_environment == FERRY'],
  ['motorways', 'road_class == MOTORWAY'],
  ['main', 'road_class == TRUNK || road_class == PRIMARY'],
];
export const bypassTowns = () => {
  const store = access.getStore();
  if (store) store.bypassTowns = true;
};
// A road piece in a town counts as about three times its length, one among
// houses as almost twice. Motorways are left alone: they have no crossings.
// No ferries either: a boat's waiting and crossing time is not riding, and
// an Iron Butt ride has no hours to give away.
const TOWN_RULES: Record<string, string>[] = [
  { if: 'road_environment == FERRY', multiply_by: '0' },
  { if: 'urban_density == CITY && road_class != MOTORWAY', multiply_by: '0.35' },
  { if: 'urban_density == RESIDENTIAL && road_class != MOTORWAY', multiply_by: '0.55' },
];

// True when the map has no road within 20 km of `p`: the point is outside
// the maps, or far out at sea. False when the engine cannot be asked; the
// route request reports that itself.
export async function offEveryMap(p: LonLat): Promise<boolean> {
  try {
    const res = await fetch(`${ENGINE}/nearest?point=${p[1]},${p[0]}`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return true;
    const d = (await res.json())?.distance;
    return !(typeof d === 'number' && d <= 20000);
  } catch {
    return false;
  }
}
// The point on a road nearest to `p`, when one is within 20 km.
async function nearestRoad(p: LonLat): Promise<LonLat | null> {
  try {
    const d = await (await fetch(`${ENGINE}/nearest?point=${p[1]},${p[0]}`, { signal: AbortSignal.timeout(4000) })).json();
    const c = d?.coordinates;
    return typeof d?.distance === 'number' && d.distance <= 20000 && Array.isArray(c) ? [c[0], c[1]] : null;
  } catch {
    return null;
  }
}
// The countries this rider may use, for a message. Maps still being built are
// left out: they are not in the engine yet, even for an admin.
export const mapsOpenText = () => listed(COUNTRIES.filter((c) => !c.soon && !closed().includes(c)).map((c) => c.name));
export const closedText = () => listed(closed().map((c) => c.name)).replace(/ and ([^ ]+)$/, ' or $1');
// True when a country's data (fuel stations, places) is for this rider.
export const countryOpen = (country: string) => !closed().some((c) => c.name === country);

// The engine's country code of the road nearest to `p` ('' when unknown).
const countryCache = new Map<string, { at: number; code: string }>();
async function countryAt(p: LonLat): Promise<string> {
  const key = `${p[0].toFixed(3)},${p[1].toFixed(3)}`;
  const hit = countryCache.get(key);
  if (hit && Date.now() - hit.at < 600000) return hit.code;
  let code = '';
  // a short hop from the point, so the answer has a road piece to name; to
  // the other side when the first hop ends outside the map's edge
  for (const bearing of [180, 0]) {
    try {
      const res = await fetch(`${ENGINE}/route`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(4000),
        body: JSON.stringify({ profile: 'moto', points: [p, offset(p, 0.2, bearing)], points_encoded: false, instructions: false, details: ['country'], snap_preventions: [] }),
      });
      const list = (await res.json())?.paths?.[0]?.details?.country as [number, number, string][] | undefined;
      code = typeof list?.[0]?.[2] === 'string' ? list[0][2] : '';
    } catch {
      /* engine down: the route request itself reports that */
    }
    if (code) break;
  }
  if (countryCache.size > 5000) countryCache.clear();
  countryCache.set(key, { at: Date.now(), code });
  return code;
}

// The countries reachable from `p` by road, bridges included but no boat,
// that this rider may use: where a long loop without ferries can turn.
const LANDS = [['estonia', 'latvia', 'lithuania', 'poland', 'germany', 'czech-republic', 'austria', 'switzerland', 'liechtenstein', 'belgium', 'netherlands', 'luxembourg', 'france', 'spain', 'portugal', 'italy', 'slovenia', 'croatia', 'bosnia-herzegovina', 'montenegro', 'serbia', 'kosovo', 'macedonia', 'albania', 'greece', 'bulgaria', 'romania', 'moldova', 'hungary', 'slovakia', 'ukraine', 'turkey'], ['finland', 'sweden', 'norway', 'denmark']];
export async function landAt(p: LonLat): Promise<string[]> {
  const code = await countryAt(p);
  const name = COUNTRIES.find((c) => c.code === code)?.name ?? (p[1] >= 59.75 ? 'finland' : 'estonia');
  return (LANDS.find((l) => l.includes(name)) ?? []).filter(countryOpen);
}

// True when `p` lies in a country this rider may not use yet.
export async function mapClosedAt(p: LonLat): Promise<boolean> {
  if (!closed().length) return false;
  const code = await countryAt(p);
  return closed().some((c) => c.code === code);
}

// Whether an engine's map carries scenery scores (it does once the map has
// been through score_scenery.py and re-imported). Asked once a minute.
const scoredCache = new Map<string, { at: number; ok: boolean }>();
async function isScored(engine: string): Promise<boolean> {
  const hit = scoredCache.get(engine);
  if (hit && Date.now() - hit.at < 60000) return hit.ok;
  let ok = false;
  try {
    const info = await (await fetch(`${engine}/info`, { signal: AbortSignal.timeout(4000) })).json();
    ok = !!info?.encoded_values && 'max_height' in info.encoded_values;
  } catch {
    /* engine down: the route request itself reports that */
  }
  scoredCache.set(engine, { at: Date.now(), ok });
  return ok;
}
export const modelFor = async (_start: LonLat, w: Weights, gravel: Gravel) => {
  const model = buildCustomModel(w, gravel, await isScored(ENGINE));
  if (access.getStore()?.bypassTowns) model.priority.push(...TOWN_RULES);
  const shun = access.getStore()?.shun;
  for (const [key, rule] of SHUN_RULES) if (shun?.[key]) model.priority.push({ if: rule, multiply_by: '0.1' });
  const rule = closedRule();
  if (rule) model.priority.push(rule);
  const avoid = access.getStore()?.avoid;
  if (avoid?.length) {
    // the engine takes areas with a request: each closed stretch is one, and no road inside it is used
    (model as { areas?: unknown }).areas = {
      type: 'FeatureCollection',
      features: avoid.map((ring, n) => ({ type: 'Feature', id: `shut${n}`, properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } })),
    };
    model.priority.push({ if: avoid.map((_, n) => `in_shut${n}`).join(' || '), multiply_by: '0' });
  }
  return model;
};

const UNPAVED = new Set(['UNPAVED', 'COMPACTED', 'FINE_GRAVEL', 'GRAVEL', 'GROUND', 'DIRT', 'GRASS', 'SAND']);
export type LonLat = [number, number];
export type Target = { km?: number; hours?: number };
export type RouteResult = {
  coords: LonLat[];
  km: number;
  hours: number;
  repeatedKm: number;
  bbox: [number, number, number, number];
  // Numbered roads ridden, longest first, and km by number length
  // (index 0 no number, 1 one-two digits, 2 three, 3 four, 4 five or more).
  roads: { ref: string; km: number }[];
  kmByDigits: number[];
  // Stretches that are not paved, as [from km, to km] along the route.
  unpaved?: [number, number][];
  // Signed speed limits, as [from km, to km, km/h] along the route.
  limits?: [number, number, number][];
  // Average scenery score 0..10 over the route, or null on a map without scores.
  scenery: number | null;
  // For "Another loop": share 0..1 of the loop on roads of loops shown before.
  same?: number;
  // "New roads for me": share 0..1 of the loop on road the rider has not ridden (recorded rides).
  newShare?: number;
  // Turns for navigation, in riding order.
  steps: Step[];
};
// One turn: `at` is the index in `coords` where it happens. Signs are the
// routing engine's: -3 sharp left, -2 left, -1 slight left, 1..3 the same to
// the right, -7/7 keep left/right, 6 roundabout (with `exit`), 9 ferry,
// -98/-8/8 U-turn, 4 arrive, 0 set off.
export type Step = { at: number; sign: number; name: string; ref: string; exit?: number };
// `unsnapped` is the index of a point the engine could not put on a road.
// `snapped` is where each requested point ended up on the road network.
type Attempt = { route: RouteResult; snapped: LonLat[] } | { route: null; unsnapped: number | null };

function haversineKm(a: LonLat, b: LonLat) {
  const r = Math.PI / 180;
  const dLat = (b[1] - a[1]) * r;
  const dLon = (b[0] - a[0]) * r;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

// Loops the rider has already been shown, for "Another loop": a new loop may
// share at most SAME_MAX of its length with them. Two lines share a point
// when they pass within 60 m of each other, the way repeated road is judged
// inside one route (both carriageways of a motorway are the same road).
export const SAME_MAX = 0.3;
// "New roads for me": what all of a loop on ridden road costs, against e.g. 0.1 for missing the length by 10 %.
const RIDDEN_WEIGHT = 1.2;
const newOf = (r: RouteResult) => {
  const ridden = riddenSeen();
  return ridden ? { newShare: Math.round((1 - sameShare(r, ridden)) * 100) / 100 } : {};
};
type Seen = Map<string, LonLat[]>;
const seenCell = (lon: number, lat: number) => `${Math.floor(lon * 500)},${Math.floor(lat * 1000)}`;

export function seenIndex(paths: LonLat[][]): Seen | null {
  const idx: Seen = new Map();
  for (const path of paths)
    for (let n = 1; n < path.length; n++) {
      const [a, b] = [path[n - 1], path[n]];
      const steps = Math.max(1, Math.ceil(haversineKm(a, b) / 0.025));
      for (let i = 0; i < steps; i++) {
        const p: LonLat = [a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps];
        const key = seenCell(p[0], p[1]);
        const list = idx.get(key);
        if (list) list.push(p);
        else idx.set(key, [p]);
      }
    }
  return idx.size ? idx : null;
}

// Share 0..1 of the route's length that runs where an earlier loop ran.
// Kept per index: the loops shown and the rider's ridden roads are two different indexes.
const sameMemo = new WeakMap<Seen, WeakMap<RouteResult, number>>();
export function sameShare(r: RouteResult, seen: Seen | null): number {
  if (!seen) return 0;
  let memos = sameMemo.get(seen);
  if (!memos) sameMemo.set(seen, (memos = new WeakMap()));
  const memo = memos.get(r);
  if (memo != null) return memo;
  const STEP = 0.1;
  let total = 0;
  let same = 0;
  let ridden = 0;
  let nextAt = 0;
  for (let n = 1; n < r.coords.length; n++) {
    const [a, b] = [r.coords[n - 1], r.coords[n]];
    const seg = haversineKm(a, b);
    while (nextAt <= ridden + seg) {
      const t = seg ? (nextAt - ridden) / seg : 0;
      const p: LonLat = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const cx = Math.floor(p[0] * 500);
      const cy = Math.floor(p[1] * 1000);
      let hit = false;
      for (let x = cx - 1; x <= cx + 1 && !hit; x++)
        for (let y = cy - 1; y <= cy + 1 && !hit; y++)
          for (const q of seen.get(`${x},${y}`) ?? [])
            if (haversineKm(p, q) < 0.06) {
              hit = true;
              break;
            }
      total++;
      if (hit) same++;
      nextAt += STEP;
    }
    ridden += seg;
  }
  const share = total ? same / total : 0;
  memos.set(r, share);
  return share;
}

function offset(p: LonLat, km: number, bearingDeg: number): LonLat {
  const b = (bearingDeg * Math.PI) / 180;
  return [
    p[0] + (km * Math.sin(b)) / (111.32 * Math.cos((p[1] * Math.PI) / 180)),
    p[1] + (km * Math.cos(b)) / 110.57,
  ];
}

// Engines whose map was built before the rough-track profile existed.
const noRough = new Set<string>();

// A long leg in pieces. One search with the rider's sliders over a leg of
// 2000 km takes minutes (2026-12-17: Tallinn to Zürich 288 s, past the plan's
// time), a piece of 500 km a few seconds: the cost of a search grows much
// faster than its length. So the leg is first asked on the plain fast roads
// (that line sets the way: a piece never sets off the wrong way), cut on that
// line about every PIECE_KM, and the pieces are asked with the sliders, side
// by side. Each cut sits on open road (the longest straight between two shape
// points near its mark, so not on a junction or in a town), and both pieces
// meeting there are held to the road's direction, so the ride goes straight
// through. A piece that comes out much longer than its fast line is asked
// again on the fast roads; a cut the route still turns back at is dropped
// and the two pieces around it are asked as one.
const PIECE_FROM_KM = 450; // a leg this long as the crow flies (about 600 km of road) is asked in pieces
const PIECE_KM = 250; // 2026-12-21: as good as 500 and about three times faster
// For a curvy ride, or one that avoids roads, each cut is moved up to this far off the fast line onto a
// riding road, so the pieces do not all meet on the motorway (curvy Tallinn to Zurich: 89 deg/km of bends
// instead of 53). Ordinary rides keep their cuts on the line: moved, they only came out longer.
const PIECE_OFF_KM = 20;
const PIECE_ROOM_KM = 8; // a cut is looked for this far either side of its mark
const PIECE_WIDE_KM = 60; // and this far, when the line near the mark is on a road the rider avoids
const PIECE_STRETCH = 1.6;
type Asked = { status: number; data: any; engine: string };
type PieceStop = { p: LonLat; km: number; orig?: number; h?: number; loose?: boolean };

const bearingOf = (a: LonLat, b: LonLat) => {
  const r = Math.PI / 180;
  const y = Math.sin((b[0] - a[0]) * r) * Math.cos(b[1] * r);
  const x = Math.cos(a[1] * r) * Math.sin(b[1] * r) - Math.sin(a[1] * r) * Math.cos(b[1] * r) * Math.cos((b[0] - a[0]) * r);
  return Math.round(((Math.atan2(y, x) / r + 360) % 360) * 10) / 10;
};

async function inPieces(
  points: LonLat[],
  model: object,
  heading: number | undefined,
  stop: AbortSignal,
  ask: (engine: string, over: Record<string, unknown>) => Promise<Asked>,
): Promise<Asked | null> {
  const turn = (over: Record<string, unknown>) => engineTurn(stop, (e) => ask(e, over));
  // The fast line: no sliders, only what the plan must not ride (closed countries, closed roads).
  // What the rider avoids (tolls, motorways, main roads, ferries) is left out of it: over a long
  // leg that alone makes the search run out of time (2026-12-17: Tallinn to Zürich without
  // motorways, no line in 137 s). Instead the cuts are put where the line is not on such a road,
  // or, where it is for long, the cut is moved onto the nearest other road (snap_preventions).
  const m = model as { priority?: { if?: string; multiply_by?: string }[]; areas?: unknown };
  const shunned = new Set(SHUN_RULES.map(([, rule]) => rule));
  const bans = { priority: (m.priority ?? []).filter((r) => r.multiply_by === '0'), ...(m.areas ? { areas: m.areas } : {}) };
  const plain = { ...bans, priority: (m.priority ?? []).filter((r) => r.multiply_by === '0' || (r.if != null && shunned.has(r.if))) };
  const shun = access.getStore()?.shun ?? {};
  const shunning = Object.values(shun).some(Boolean);
  // epsilon 1.2: the line only places the cuts, so a few km longer is fine (Tallinn to Zurich 1.7 s, not 25)
  const line = await turn({ custom_model: bans, instructions: false, 'astarbi.epsilon': 1.2, details: shunning ? ['road_class', 'toll', 'road_environment'] : [] });
  const fast = line.status === 200 ? line.data?.paths?.[0] : null;
  if (!fast?.points?.coordinates?.length) return null;
  const c: LonLat[] = fast.points.coordinates.map((x: number[]) => [x[0], x[1]]);
  const along = [0];
  for (let i = 1; i < c.length; i++) along.push(along[i - 1] + haversineKm(c[i - 1], c[i]));
  // where each asked point lies on the line
  const at: number[] = [];
  let from = 0;
  for (const w of (fast.snapped_waypoints?.coordinates ?? points) as number[][]) {
    let best = from;
    let d = Infinity;
    for (let i = from; i < c.length && d > 0.001; i++) {
      const x = haversineKm(c[i], [w[0], w[1]]);
      if (x < d) [d, best] = [x, i];
    }
    at.push(best);
    from = best;
  }
  if (at.length !== points.length) return null;

  // the line's stretches on a road the rider avoids: no cut there
  const avoided = new Uint8Array(c.length);
  if (shunning) {
    const mark = (name: string, hit: (v: unknown) => boolean) => {
      for (const [a, b, v] of (fast.details?.[name] ?? []) as [number, number, unknown][]) if (hit(v)) avoided.fill(1, a, b);
    };
    if (shun.motorways) mark('road_class', (v) => v === 'MOTORWAY');
    if (shun.main) mark('road_class', (v) => v === 'TRUNK' || v === 'PRIMARY');
    if (shun.toll) mark('toll', (v) => v === 'ALL');
    if (shun.ferries) mark('road_environment', (v) => v === 'FERRY');
  }
  const stops: PieceStop[] = [];
  for (let leg = 0; leg < points.length; leg++) {
    stops.push({ p: points[leg], km: along[at[leg]], orig: leg });
    if (leg === points.length - 1) break;
    const [a, b] = [along[at[leg]], along[at[leg + 1]]];
    const n = Math.ceil((b - a) / PIECE_KM);
    for (let j = 1; j < n; j++) {
      const mark = a + (j * (b - a)) / n;
      let best = -1;
      for (const room of shunning ? [PIECE_ROOM_KM, PIECE_WIDE_KM] : [PIECE_ROOM_KM]) {
        let len = 0.05; // a stretch shorter than 50 m is a junction or a town
        for (let i = at[leg]; i < at[leg + 1]; i++) {
          if (along[i + 1] < mark - room) continue;
          if (along[i] > mark + room) break;
          const d = along[i + 1] - along[i];
          if (d > len && d < 2 && !avoided[i]) [len, best] = [d, i]; // longer than 2 km in one line: a ferry
        }
        if (best >= 0) break;
      }
      if (best >= 0)
        stops.push({
          p: [(c[best][0] + c[best + 1][0]) / 2, (c[best][1] + c[best + 1][1]) / 2],
          km: (along[best] + along[best + 1]) / 2,
          h: bearingOf(c[best], c[best + 1]),
        });
      else if (shunning) {
        // on an avoided road for 120 km: the cut goes onto the nearest other road, its direction unknown
        let i = at[leg];
        while (i < at[leg + 1] && along[i] < mark) i++;
        stops.push({ p: c[i], km: along[i], loose: true });
      }
    }
  }
  const snapOff = [
    ...(shun.motorways || shun.toll ? ['motorway'] : []),
    ...(shun.main ? ['trunk'] : []),
    ...(shun.ferries ? ['ferry'] : []),
  ];
  if (stops.length === points.length) return null;
  const curvyRule = (m.priority ?? []).find((r) => r.if === 'curvature > 0.97');
  const curvy = curvyRule != null && Number(curvyRule.multiply_by) < 0.65; // curvy slider above about 45%
  if (curvy || shunning) {
    const before = stops.map((s) => ({ ...s }));
    const spots = offLine(stops);
    // Each new cut is tried on a short ride past it: its road and direction there, and no turning back.
    const on = (km: number) => {
      let i = 0;
      while (i < c.length - 1 && along[i] < km) i++;
      return c[i];
    };
    const tried = await Promise.all(
      before.map(async (s, k): Promise<PieceStop> => {
        if (s.orig != null) return s;
        for (const p of spots[k]) {
          const got = await turn({
            points: [on(Math.max(before[k - 1].km, s.km - 45)), p, on(Math.min(before[k + 1].km, s.km + 45))],
            pass_through: true,
            instructions: false,
            details: [],
            ...(snapOff.length ? { snap_preventions: snapOff } : {}),
          });
          const way = got.status === 200 ? (got.data?.paths?.[0]?.points?.coordinates as LonLat[] | undefined) : undefined;
          if (!way || spurKm(way, p) > 0.1) continue;
          let n = 0;
          let d = Infinity;
          way.forEach((x, i) => {
            const v = haversineKm(x, p);
            if (v < d) [d, n] = [v, i];
          });
          let best = -1;
          let len = 0.05;
          for (const dir of [1, -1]) {
            let run = 0;
            for (let i = dir > 0 ? n : n - 1; i >= 0 && i < way.length - 1 && run < 5; i += dir) {
              const seg = haversineKm(way[i], way[i + 1]);
              run += seg;
              if (seg > len && seg < 2) [len, best] = [seg, i];
            }
          }
          if (best < 0) continue;
          return { p: [(way[best][0] + way[best + 1][0]) / 2, (way[best][1] + way[best + 1][1]) / 2], km: s.km, h: bearingOf(way[best], way[best + 1]) };
        }
        return s;
      }),
    );
    stops.splice(0, stops.length, ...tried);
  }

  const piecesOf = (list: PieceStop[]) => {
    const out: PieceStop[][] = [];
    let cur = [list[0]];
    for (const s of list.slice(1)) {
      cur.push(s);
      if (s.orig == null) {
        out.push(cur);
        cur = [s];
      }
    }
    out.push(cur);
    return out;
  };
  const key = (pc: PieceStop[]) => pc.map((s) => s.p.join(',')).join(';');
  const done = new Map<string, any>();
  const askPiece = async (pc: PieceStop[]) => {
    const hs = pc.map((s, k) => s.h ?? (k === 0 && s.orig === 0 && heading != null ? heading : null));
    const over = (cm: object) => ({
      points: pc.map((s) => s.p),
      pass_through: pc.length > 2,
      custom_model: cm,
      ...(pc.some((s) => s.loose) && snapOff.length ? { snap_preventions: snapOff } : {}),
      // "NaN": no heading at that point (the engine refuses null)
      ...(hs.some((h) => h != null) ? { headings: hs.map((h) => h ?? 'NaN'), heading_penalty: 120 } : { headings: undefined }),
    });
    let got = await turn(over(model));
    let path = got.status === 200 ? got.data?.paths?.[0] : null;
    const fastKm = pc[pc.length - 1].km - pc[0].km;
    if (path && path.distance / 1000 > fastKm * PIECE_STRETCH + 5) {
      got = await turn(over(plain));
      path = got.status === 200 ? got.data?.paths?.[0] : path;
    }
    if (!path) throw Object.assign(new Error('PIECE_FAILED'), { got });
    done.set(key(pc), path);
  };
  let list = stops;
  for (let round = 0; ; round++) {
    const pieces = piecesOf(list);
    try {
      await Promise.all(pieces.filter((pc) => !done.has(key(pc))).map(askPiece));
    } catch (e) {
      if ((e as Error)?.message === 'PIECE_FAILED') return null; // the plan is asked whole, the usual way
      throw e;
    }
    const joined = joinPieces(pieces, pieces.map((pc) => done.get(key(pc))));
    const coords = joined.points.coordinates as LonLat[];
    // a cut the route turns back at: dropped, the pieces around it asked as one
    const bad = list.filter((s) => s.orig == null && spurKm(coords, s.p) > 0.1);
    if (!bad.length || round > 0) return { status: 200, data: { paths: [joined] }, engine: ENGINE };
    list = list.filter((s) => !bad.includes(s));
  }
}

// Each cut is moved off the fast line, onto a riding road up to PIECE_OFF_KM away. All cuts are chosen
// together: good roads, with the least way round (no zigzag).
function offLine(stops: PieceStop[]): LonLat[][] {
  type C = { p: LonLat; worth: number };
  const cand = stops.map((s): C[] => (s.orig != null ? [{ p: s.p, worth: 0 }] : [{ p: s.p, worth: -8 }, ...ridingRoadsNear(s.p, PIECE_OFF_KM)]));
  const spots: LonLat[][] = stops.map(() => []);
  let cost = cand[0].map(() => 0);
  const back: number[][] = [];
  for (let k = 1; k < cand.length; k++) {
    const b: number[] = [];
    cost = cand[k].map((x) => {
      let best = Infinity;
      let at = 0;
      cand[k - 1].forEach((y, n) => {
        const v = cost[n] + haversineKm(y.p, x.p);
        if (v < best) [best, at] = [v, n];
      });
      b.push(at);
      return best - x.worth;
    });
    back.push(b);
  }
  let at = cost.indexOf(Math.min(...cost));
  for (let k = cand.length - 1; k > 0; k--) {
    // the chosen spot first, then the best others near it
    const pick = cand[k][at];
    if (stops[k].orig == null && at > 0)
      spots[k] = [pick, ...cand[k].slice(1).filter((x) => x !== pick).sort((x, y) => haversineKm(x.p, pick.p) - x.worth - haversineKm(y.p, pick.p) + y.worth)].slice(0, 4).map((x) => x.p);
    at = back[k - 1][at];
  }
  return spots;
}

// The pieces' answers as one, in the engine's own form: indexes moved along,
// the arrivals at the cuts left out, the asked points' snaps only.
function joinPieces(pieces: PieceStop[][], paths: any[]) {
  const coordinates: number[][] = [];
  const instructions: any[] = [];
  const details: Record<string, any[]> = {};
  const snapped: number[][] = [];
  const bbox = [180, 90, -180, -90];
  let distance = 0;
  let time = 0;
  paths.forEach((p, k) => {
    const off = coordinates.length ? coordinates.length - 1 : 0;
    const pc: number[][] = p.points.coordinates;
    coordinates.push(...(k ? pc.slice(1) : pc));
    for (const ins of p.instructions ?? []) {
      if (ins.sign === 4 && k < paths.length - 1) continue;
      instructions.push({ ...ins, interval: (ins.interval ?? []).map((i: number) => i + off) });
    }
    for (const [name, list] of Object.entries(p.details ?? {}))
      (details[name] ??= []).push(...(list as [number, number, unknown][]).map(([a, b, v]) => [a + off, b + off, v]));
    ((p.snapped_waypoints?.coordinates ?? []) as number[][]).forEach((s, n) => {
      if (pieces[k][n]?.orig != null) snapped.push(s);
    });
    if (p.bbox) [bbox[0], bbox[1], bbox[2], bbox[3]] = [Math.min(bbox[0], p.bbox[0]), Math.min(bbox[1], p.bbox[1]), Math.max(bbox[2], p.bbox[2]), Math.max(bbox[3], p.bbox[3])];
    distance += p.distance;
    time += p.time;
  });
  return { points: { type: 'LineString', coordinates }, instructions, details, snapped_waypoints: { type: 'MultiPoint', coordinates: snapped }, bbox, distance, time };
}

// `extra`: more engine settings for this one search (the engine's own round trip: algorithm, round_trip.*).
async function ghRoute(points: LonLat[], customModel: { rough?: boolean } & object, heading?: number, retried = false, quick = false, extra: Record<string, unknown> = {}): Promise<Attempt> {
  const { rough, ...model } = customModel;
  // a long curvy ride over a ferry searches most of the map: about 40 s.
  // The time counts from here, the wait for a turn included.
  const store = access.getStore();
  const budget = store?.patient ? 600000 : 55000;
  const until = Date.now() + budget;
  // One request also has its own limit, by how far apart its points are. Two
  // places no road joins (an island or the far shore with ferries switched
  // off) make the engine search every road of every country before it gives
  // up: minutes, now that the map is thirteen countries. A real route is found
  // in a fraction of this, so past the limit the answer is "no route" and a
  // loop plan goes on with its other candidates.
  let crowKm = 0;
  for (let n = 1; n < points.length; n++) crowKm += haversineKm(points[n - 1], points[n]);
  // `quick`: the candidates of a loop, where a real answer takes well under a second.
  const cap = quick ? Math.max(3000, Math.round(crowKm * 20)) : Math.max(4000, Math.round(crowKm * 40));
  const limit = AbortSignal.timeout(budget);
  const stop = store?.left ? AbortSignal.any([limit, store.left]) : limit;
  let res: { status: number; data: any };
  let profile = 'moto';
  let asked = 0;
  let given = 0;
  // `over`: settings of this one request in place of the plan's (a piece of a long ride, its fast line).
  const ask = (engine: string, over: Record<string, unknown> = {}) => {
    profile = rough && !noRough.has(engine) ? 'moto_rough' : 'moto';
    asked = Date.now();
    given = Math.max(1000, Math.min(cap, until - asked));
    return isScored(engine).then((scored) =>
      askEngine(
        `${engine}/route`,
        {
          profile,
          points,
          points_encoded: false,
          instructions: true,
          locale: 'en',
          pass_through: points.length > 2,
          // The way the rider is moving, so a reroute does not start with a U-turn.
          ...(heading != null ? { headings: [heading], heading_penalty: 120 } : {}),
          details: ['edge_id', 'street_ref', 'max_length', 'surface', 'max_speed', ...(scored ? ['max_height'] : [])],
          custom_model: model,
          // The engine stops searching by itself when the time is up, also when nobody waits any more.
          timeout_ms: given,
          ...extra,
          ...over,
        },
        stop,
      ).then((r) => ({ ...r, engine })),
    );
  };
  let engine = ENGINE;
  try {
    let got: Awaited<ReturnType<typeof ask>> | null = null;
    // A leg of many hundred km is asked in pieces (inPieces): one search over it takes minutes.
    if (!quick && !retried && !Object.keys(extra).length && points.some((p, n) => n > 0 && haversineKm(points[n - 1], p) > PIECE_FROM_KM))
      got = await inPieces(points, model, heading, stop, ask);
    if (got) engine = ENGINE;
    else {
      try {
        got = await engineTurn(stop, (e) => ask(e));
      } catch (e) {
        // One engine of several did not answer: the next turn goes to another.
        if (ENGINES.length < 2 || stop.aborted || (e as Error)?.message === 'ROUTING_BUSY') throw e;
        got = await engineTurn(stop, (e) => ask(e));
      }
      engine = got.engine;
    }
    res = got;
  } catch (e) {
    if ((e as Error)?.message === 'ROUTING_BUSY') throw e;
    throw new Error(store?.left?.aborted ? 'ROUTING_LEFT' : limit.aborted || (e as Error)?.name === 'TimeoutError' ? 'ROUTING_SLOW' : 'ROUTING_DOWN', { cause: e });
  }
  const data = res.data;
  const ok = res.status >= 200 && res.status < 300;
  const scored = await isScored(engine);
  // Out of time, the engine says "no connection found", the same as for two places no road joins.
  if (!ok && !data?.paths && /Connection between locations not found/.test(data?.message ?? '') && Date.now() - asked >= given * 0.9) {
    if (given < cap) throw new Error('ROUTING_SLOW'); // the whole plan's time ran out
    if (store) store.gaveUp = true;
    return { route: null, unsnapped: null };
  }
  // The engine's memory limit for one search (routing.max_visited_nodes in routing/config.yml): the same as running out of time.
  if (!ok && !data?.paths && /maximum nodes exceeded/i.test(data?.message ?? '')) {
    if (store) store.gaveUp = true;
    return { route: null, unsnapped: null };
  }
  if (profile === 'moto_rough' && res.status === 400 && /profile/i.test(data?.message ?? '') && !data?.paths) {
    noRough.add(engine); // an older map: ride without the rough tracks
    return ghRoute(points, model, heading, retried, quick, extra);
  }
  const path = data?.paths?.[0];
  // A point just past the map's outermost road (North Cape is a few metres
  // beyond the northernmost one) is refused as out of bounds, though a road
  // is right there: it is moved onto that road and the route asked again.
  const out = !path && /Point (\d+) is out of bounds/.exec(data?.message ?? '');
  if (out && !retried) {
    const moved = await nearestRoad(points[Number(out[1])]);
    if (moved) return ghRoute(points.map((p, n) => (n === Number(out[1]) ? moved : p)), customModel, heading, true, quick, extra);
  }
  // The engine itself failed (out of memory, a fault inside it): that is not "no road here", and the rider is told so.
  if (!path && (res.status >= 500 || (!ok && typeof data?.message !== 'string'))) {
    console.error('routing engine answered', res.status, String(data?.message ?? '').slice(0, 200));
    throw new Error('ROUTING_DOWN');
  }
  if (!ok || !path) {
    // Usually a point with no road near it: sea, or outside the loaded map.
    const m = /Cannot find point (\d+)/.exec(data?.message ?? '');
    return { route: null, unsnapped: m ? Number(m[1]) : null };
  }
  const coords: LonLat[] = path.points.coordinates.map((c: number[]) => [c[0], c[1]]);

  // Distance ridden where the route has already been, earlier on. Judged by
  // position, not by road section: the two carriageways of a motorway are
  // separate sections in the map data, yet riding out on one and home on the
  // other is the same road to a rider. A point every 50 m counts as repeated
  // when an earlier part of the route, at least 1 km of riding before it,
  // passes within 60 m.
  const STEP = 0.05;
  const cellOf = (lon: number, lat: number) => [Math.floor(lon * 500), Math.floor(lat * 1000)]; // about 110 m cells this far north
  const passed = new Map<string, { lon: number; lat: number; km: number }[]>();
  let repeatedKm = 0;
  let riddenKm = 0;
  let nextAt = 0;
  for (let n = 1; n < coords.length; n++) {
    const a = coords[n - 1];
    const b = coords[n];
    const seg = haversineKm(a, b);
    while (nextAt <= riddenKm + seg) {
      const t = seg ? (nextAt - riddenKm) / seg : 0;
      const lon = a[0] + (b[0] - a[0]) * t;
      const lat = a[1] + (b[1] - a[1]) * t;
      const [cx, cy] = cellOf(lon, lat);
      let again = false;
      for (let x = cx - 1; x <= cx + 1 && !again; x++)
        for (let y = cy - 1; y <= cy + 1 && !again; y++)
          for (const q of passed.get(`${x},${y}`) ?? [])
            if (nextAt - q.km > 1 && haversineKm([lon, lat], [q.lon, q.lat]) < 0.06) {
              again = true;
              break;
            }
      if (again) repeatedKm += STEP;
      const key = `${cx},${cy}`;
      const list = passed.get(key);
      if (list) list.push({ lon, lat, km: nextAt });
      else passed.set(key, [{ lon, lat, km: nextAt }]);
      nextAt += STEP;
    }
    riddenKm += seg;
  }
  const span = (from: number, to: number) => {
    let d = 0;
    for (let i = from; i < to; i++) d += haversineKm(coords[i], coords[i + 1]);
    return d;
  };
  const byRef = new Map<string, number>();
  for (const [from, to, ref] of (path.details?.street_ref ?? []) as [number, number, string | null][]) {
    if (ref) byRef.set(ref, (byRef.get(ref) ?? 0) + span(from, to));
  }
  const roads = [...byRef]
    .map(([ref, km]) => ({ ref, km: Math.round(km * 10) / 10 }))
    .filter((r) => r.km >= 1)
    .sort((a, b) => b.km - a.km)
    .slice(0, 12);
  const kmByDigits = [0, 0, 0, 0, 0];
  for (const [from, to, code] of (path.details?.max_length ?? []) as [number, number, number | null][]) {
    const i = code != null && code >= 1 && code <= 5 ? Math.round(code) - 1 : 0;
    kmByDigits[i] += span(from, to);
  }
  // Signed speed limits, as [from km, to km, km/h]; a road with no sign has none.
  const limits: [number, number, number][] = [];
  {
    let at = 0;
    let done = 0;
    for (const [from, to, v] of (path.details?.max_speed ?? []) as [number, number, number | null][]) {
      at += span(done, from);
      const d = span(from, to);
      done = to;
      if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 200) {
        const last = limits[limits.length - 1];
        if (last && last[2] === v && at - last[1] < 0.01) last[1] = at + d;
        else limits.push([at, at + d, Math.round(v)]);
      }
      at += d;
    }
  }
  // Unpaved stretches, as km from the start: where a week of rain matters.
  const unpaved: [number, number][] = [];
  {
    let at = 0;
    let done = 0;
    for (const [from, to, kind] of (path.details?.surface ?? []) as [number, number, string | null][]) {
      at += span(done, from);
      const d = span(from, to);
      done = to;
      if (kind && UNPAVED.has(kind.toUpperCase())) {
        const last = unpaved[unpaved.length - 1];
        if (last && at - last[1] < 0.2) last[1] = at + d;
        else unpaved.push([at, at + d]);
      }
      at += d;
    }
  }
  let scoreKm = 0;
  let scoredKm = 0;
  for (const [from, to, v] of (path.details?.max_height ?? []) as [number, number, number | null][]) {
    if (v == null || !Number.isFinite(v)) continue;
    const d = span(from, to);
    scoreKm += Math.min(10, Math.max(0, (v - 1) / 0.4)) * d;
    scoredKm += d;
  }
  // Turns only: "continue" lines and the shaping points a loop is built on
  // are not something to tell a rider.
  const steps: Step[] = [];
  for (const ins of (path.instructions ?? []) as any[]) {
    const at = ins.interval?.[0];
    if (typeof at !== 'number' || ins.sign === 5) continue;
    if (ins.sign === 0 && steps.length) continue;
    steps.push({
      at,
      sign: ins.sign,
      name: typeof ins.street_name === 'string' ? ins.street_name.slice(0, 80) : '',
      ref: typeof ins.street_ref === 'string' ? ins.street_ref.slice(0, 20) : '',
      ...(ins.sign === 6 && typeof ins.exit_number === 'number' ? { exit: ins.exit_number } : {}),
    });
  }
  return {
    route: {
      coords,
      steps,
      km: path.distance / 1000,
      hours: path.time / 3.6e6,
      repeatedKm,
      bbox: path.bbox,
      roads,
      kmByDigits: kmByDigits.map((k) => Math.round(k * 10) / 10),
      limits: limits.map(([a, b, v]) => [Math.round(a * 1000) / 1000, Math.round(b * 1000) / 1000, v] as [number, number, number]),
      unpaved: unpaved.filter(([a, b]) => b - a >= 0.3).map(([a, b]) => [Math.round(a * 10) / 10, Math.round(b * 10) / 10] as [number, number]),
      scenery: scored && scoredKm > 0 ? Math.round((scoreKm / scoredKm) * 10) / 10 : null,
    },
    snapped: (path.snapped_waypoints?.coordinates ?? points).map((c: number[]) => [c[0], c[1]]),
  };
}

// A via point on a dead-end road makes the route ride in and straight back
// out. If the route does that around `via`, return the junction where the
// detour starts, so the via point can be moved there. Otherwise null.
function spurBase(coords: LonLat[], via: LonLat): LonLat | null {
  return spur(coords, via)?.base ?? null;
}

// How many km the route rides down a road to `via` only to come straight back
// on it; 0 when it passes through.
export function spurKm(coords: LonLat[], via: LonLat): number {
  return spur(coords, via)?.km ?? 0;
}

function spur(coords: LonLat[], via: LonLat): { base: LonLat; km: number } | null {
  let k = -1;
  let best = 0.05; // the route passes through its via points, so this is near zero
  for (let n = 1; n < coords.length - 1; n++) {
    const d = haversineKm(coords[n], via);
    if (d < best) {
      best = d;
      k = n;
    }
  }
  if (k < 0) return null;
  const { along, grid } = spurIndex(coords);
  // the nearest of the route's points from..to (inclusive) to p, within about 330 m
  // (flat-earth distance: exact enough at this size, and cheap)
  const nearest = (p: LonLat, from: number, to: number) => {
    const x = Math.floor(p[0] / CELL_LON);
    const y = Math.floor(p[1] / CELL_LAT);
    const kx = 111.32 * Math.cos((p[1] * Math.PI) / 180);
    let d2 = Infinity;
    let at = -1;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const list = grid.get((x + dx) * 100000 + (y + dy));
        if (!list) continue;
        for (const n of list) {
          if (n < from || n > to) continue;
          const ex = (coords[n][0] - p[0]) * kx;
          const ey = (coords[n][1] - p[1]) * 110.57;
          const e = ex * ex + ey * ey;
          if (e < d2) {
            d2 = e;
            at = n;
          }
        }
      }
    return { d: Math.sqrt(d2), at };
  };
  // The point `km` back along the route from coords[n].
  const backFrom = (n: number, km: number): LonLat => {
    let i = n;
    while (i > 0 && along[n] - along[i - 1] < km) i--;
    return coords[Math.max(0, i - 1)];
  };
  // From the turn-back point, follow the way out while it stays near the way
  // in (within 300 m: the way back may take the other carriageway of a dual
  // road or a parallel road for a while), and find where it last runs on the
  // way in itself. That is where the stub begins.
  const CORRIDOR = 0.3;
  const SAME = 0.025;
  let lengthKm = 0;
  let base: LonLat | null = null;
  const tryTip = (tip: number) => {
    let from = tip;
    while (from > 0 && along[tip] - along[from - 1] < SPUR_MAX_KM) from--;
    let joined = -1; // the point of the way in where the way out last ran on it
    let left = -1; // and that point on the way out
    for (let j = tip + 1; j < coords.length && along[j] - along[tip] < SPUR_MAX_KM; j++) {
      const { d, at } = nearest(coords[j], from, tip - 1);
      if (d > CORRIDOR) break;
      if (d < SAME && (joined < 0 || at < joined)) {
        joined = at;
        left = j;
      }
    }
    if (joined < 0) return;
    // both legs: a turn-back point picked too far along would count the stub twice on one side
    const len = Math.min(along[tip] - along[joined], along[left] - along[tip]);
    if (len > lengthKm) {
      lengthKm = len;
      // a little before the stub begins, on the road ridden in: a via point
      // there is passed straight through, with no turn-back left at all
      base = backFrom(joined, 0.06);
    }
  };
  // Turn-back points are tried about every 100 m, not at every point: on a
  // town street or a curvy road there are hundreds within 1.5 km.
  tryTip(k);
  for (const dir of [1, -1]) {
    let last = along[k];
    for (let n = k + dir; n > 0 && n < coords.length - 1 && Math.abs(along[n] - along[k]) < 1.5; n += dir) {
      if (Math.abs(along[n] - last) < 0.1) continue;
      last = along[n];
      tryTip(n);
    }
  }
  return lengthKm > 0.15 && base ? { base, km: lengthKm } : null;
}

// km along the route at each point, and a coarse grid of its points (cells of
// about 330 m) to find its own points near a place quickly. Made once per
// route: the loop planner asks about every via point of the same route.
const CELL_LON = 0.006;
const CELL_LAT = 0.003;
const SPUR_MAX_KM = 30;
const spurIndexes = new WeakMap<LonLat[], { along: number[]; grid: Map<number, number[]> }>();
function spurIndex(coords: LonLat[]) {
  const known = spurIndexes.get(coords);
  if (known) return known;
  const along = [0];
  for (let n = 1; n < coords.length; n++) along.push(along[n - 1] + haversineKm(coords[n - 1], coords[n]));
  const grid = new Map<number, number[]>();
  coords.forEach((p, n) => {
    const key = Math.floor(p[0] / CELL_LON) * 100000 + Math.floor(p[1] / CELL_LAT);
    const list = grid.get(key);
    if (list) list.push(n);
    else grid.set(key, [n]);
  });
  const made = { along, grid };
  spurIndexes.set(coords, made);
  return made;
}

export async function routeAtoB(start: LonLat, end: LonLat, w: Weights, gravel: Gravel, heading?: number) {
  return (await ghRoute([start, end], await modelFor(start, w, gravel), heading)).route;
}

// A route through the given points, in order. `stops` are the places the
// rider really goes to (fuel, added stops): riding in and back out there is
// right. The other points only hold the route's shape, and one of those can
// make the route ride down a road and straight back; such a point is moved
// back to the junction where that stub starts.
export async function routeVia(points: LonLat[], w: Weights, gravel: Gravel, heading?: number, stops: LonLat[] = []) {
  const model = await modelFor(points[0], w, gravel);
  let pts = points;
  let found = await ghRoute(pts, model, heading);
  for (let pass = 0; pass < 3 && found.route && pts.length > 2; pass++) {
    const now = found;
    const isStop = (p: LonLat) => stops.some((s) => haversineKm(s, p) < 0.03);
    // moved to where the stub leaves the through road, so the route keeps its shape
    let moved = false;
    const keep = pts.map((p, n) => {
      if (n === 0 || n === pts.length - 1 || isStop(p)) return p;
      const base = spurBase(now.route.coords, now.snapped[n] ?? p);
      if (base) moved = true;
      return base ?? p;
    });
    if (!moved) break;
    const next = await ghRoute(keep, model, heading);
    if (!next.route || next.route.repeatedKm >= found.route.repeatedKm) break;
    pts = keep;
    found = next;
  }
  return found.route;
}

// One try at a route through `points`; when a point has no road near it (sea,
// outside the map) `unsnapped` says which, so the caller can move it.
export async function tryVia(points: LonLat[], w: Weights, gravel: Gravel): Promise<{ route: RouteResult | null; unsnapped: number | null }> {
  const a = await ghRoute(points, await modelFor(points[0], w, gravel));
  return a.route ? { route: a.route, unsnapped: null } : { route: null, unsnapped: a.unsnapped };
}

// Out and back: the one-way half of a ride of `totalKm` that returns the
// same way. Tries twelve compass directions, stretches each toward the
// wanted length, and keeps the quickest ones that are long enough. The
// caller picks the turnaround place near the far end and routes there and back.
export async function routeOutbound(start: LonLat, totalKm: number, w: Weights, gravel: Gravel, seed: number): Promise<RouteResult | null> {
  const model = await modelFor(start, w, gravel);
  const half = (totalKm / 2) * 1.02; // a little long, so there is a place to turn past the half-way mark
  // A far point can land where there is no road (wilderness, sea): then a
  // little to either side is tried.
  const one = async (heading: number, dist: number) => {
    for (const side of [0, 5, -5, 10, -10]) {
      try {
        const r = (await ghRoute([start, offset(start, dist, heading + side)], model)).route;
        if (r) return r;
      } catch {
        return null;
      }
    }
    return null;
  };
  let pool = await Promise.all(
    Array.from({ length: 12 }, async (_, i) => {
      const heading = i * 30 + (seed % 2) * 15; // "Another" also looks between the first directions
      const dist = half / 1.25;
      return { heading, dist, r: await one(heading, dist) };
    }),
  );
  for (let round = 0; round < 3; round++) {
    pool = await Promise.all(
      pool.map(async (c) => {
        if (!c.r || Math.abs(c.r.km - half) / half < 0.02) return c;
        const dist = c.dist * Math.min(1.6, Math.max(0.6, half / c.r.km));
        const r = await one(c.heading, dist);
        // a direction that runs into the sea or a border keeps its best try
        return r && Math.abs(r.km - half) < Math.abs(c.r.km - half) ? { ...c, dist, r } : c;
      }),
    );
  }
  const fits = pool
    .filter((c): c is { heading: number; dist: number; r: RouteResult } => !!c.r && c.r.km >= totalKm / 2 && c.r.km <= half * 1.06)
    .sort((a, b) => a.r.hours / a.r.km - b.r.hours / b.r.km);
  if (!fits.length) return null;
  return fits[Math.floor(seed / 2) % Math.min(3, fits.length)].r;
}

// Places a loop without ferries cannot turn at: an island, or the far shore
// of a bay, where no road leads from the start. The engine only finds that
// out by searching every road there is, so what it found is remembered: a
// place is asked about once, and after that the loop is pulled away from it
// at no cost. Kept by the area the ride starts in (about 100 km) and the
// place (about 1.5 km), for a week, in this process.
const NO_ROAD_MS = 7 * 86400_000;
const gNoRoad = globalThis as unknown as { __motonavNoRoad?: Map<string, number> };
const noRoad = (gNoRoad.__motonavNoRoad ??= new Map<string, number>());
const noRoadKey = (start: LonLat, p: LonLat) => `${Math.round(start[0])},${Math.round(start[1])}>${Math.floor(p[0] * 40)},${Math.floor(p[1] * 80)}`;
const hasNoRoad = (start: LonLat, p: LonLat) => (noRoad.get(noRoadKey(start, p)) ?? 0) > Date.now();
function markNoRoad(start: LonLat, p: LonLat) {
  if (noRoad.size > 50000) for (const [k, until] of noRoad) if (until < Date.now() || noRoad.size > 40000) noRoad.delete(k);
  noRoad.set(noRoadKey(start, p), Date.now() + NO_ROAD_MS);
}

// Runs the candidates of a plan side by side and does not wait for the last
// ones: once most have answered (70%) and enough of them are usable, the
// stragglers get a moment more and are then stopped, at the engine too. A
// slow candidate is nearly always a bad one (it is searching for a way to a
// place that has none), so the choice is made from the ones that came back.
async function mostOf<T>(tasks: (() => Promise<T | null>)[], share = 0.7, graceMs = 400): Promise<(T | null)[]> {
  const store = access.getStore();
  const stops = tasks.map(() => new AbortController());
  const out: (T | null)[] = tasks.map(() => null);
  const need = Math.ceil(tasks.length * share);
  const usable = Math.ceil(tasks.length * 0.35);
  let done = 0;
  let good = 0;
  return new Promise((resolve, reject) => {
    let over = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (fail?: Error) => {
      if (over) return;
      over = true;
      if (timer) clearTimeout(timer);
      for (const s of stops) s.abort();
      if (fail) reject(fail);
      else resolve(out);
    };
    tasks.forEach((task, n) => {
      const left = store?.left ? AbortSignal.any([store.left, stops[n].signal]) : stops[n].signal;
      (store ? access.run({ ...store, left }, task) : task()).then(
        (r) => {
          if (over) return;
          out[n] = r;
          done++;
          if (r) good++;
          if (done === tasks.length) finish();
          else if (done >= need && good >= usable && !timer) timer = setTimeout(finish, graceMs);
        },
        (e: Error) => {
          if (over) return;
          // the engine is full or gone, or the rider left: that ends the whole plan, not one candidate
          if (['ROUTING_BUSY', 'ROUTING_DOWN', 'ROUTING_SLOW'].includes(e?.message) || store?.left?.aborted) return finish(e);
          done++;
          if (done === tasks.length) finish();
        },
      );
    });
  });
}

// Round trip: lay a ring of three via points beside the start, in several
// compass directions, and keep the loop that hits the target and repeats the
// least road. A via point that lands in the sea is pulled toward the start.
export async function routeRoundTrip(
  start: LonLat,
  target: Target,
  w: Weights,
  gravel: Gravel,
  seed: number,
  avoid: LonLat[][] = [],
): Promise<(RouteResult & { others?: RouteResult[] }) | null> {
  const seen = seenIndex(avoid);
  const model = await modelFor(start, w, gravel);
  // where each ring loop's turning points landed on the roads, for unstub()
  const snappedOf = new WeakMap<RouteResult, LonLat[]>();
  // A ferry inside a loop wrecks the timing and is rarely what the rider wants.
  model.priority.push({ if: 'road_environment == FERRY', multiply_by: '0' });

  const byTime = target.hours != null;
  const goal = byTime ? target.hours! : target.km!;
  const measure = (r: RouteResult) => (byTime ? r.hours : r.km);
  const guessKm = byTime ? goal * 60 : goal;
  const DETOUR = 1.35; // roads are longer than the ring drawn through them

  const loop = async (radiusKm: number, heading: number, clockwise: boolean) => {
    const centre = offset(start, radiusKm, heading);
    const turn = clockwise ? 90 : -90;
    // Each turning point moves to a road worth riding, when one is close
    // enough not to bend the loop out of shape: the most scenic small road
    // nearby when the rider asked mostly for scenery (that is what takes a
    // loop out to the coast), else the nearest road ranked good by its
    // number, when curvy roads were asked for at all.
    const reach = Math.min(radiusKm * 0.5, 20);
    const via = [1, 2, 3].map((i) => {
      const p = offset(centre, radiusKm, heading + 180 + turn * i);
      return (
        (w.scenery >= 200 && w.scenery >= w.curvy && scenicRoadNear(p, reach, !!gravel)) ||
        (w.curvy >= 200 && nearestGoodRoad(p, reach, !!gravel)) ||
        p
      );
    });
    const pull = (v: LonLat): LonLat => [v[0] + (start[0] - v[0]) * 0.35, v[1] + (start[1] - v[1]) * 0.35];
    let found: { route: RouteResult; snapped: LonLat[] } | null = null;
    for (let attempt = 0; attempt < 4 && !found; attempt++) {
      // a turning point known to have no road to it is pulled toward the start, like one in the sea
      for (let n = 0; n < via.length; n++) for (let k = 0; k < 4 && hasNoRoad(start, via[n]); k++) via[n] = pull(via[n]);
      const a = await ghRoute([start, ...via, start], model, undefined, false, true);
      if (a.route) {
        found = a;
        break;
      }
      const i = a.unsnapped;
      if (i != null) {
        if (i < 1 || i > 3) return null;
        via[i - 1] = pull(via[i - 1]);
        continue;
      }
      // No road joins these points. Which turning point is the island? Each is asked about alone, once.
      const alone = await Promise.all(via.map((v) => ghRoute([start, v], model, undefined, false, true).then((r) => !!r.route)));
      if (alone.every(Boolean)) return null;
      alone.forEach((ok, n) => {
        if (!ok) markNoRoad(start, via[n]);
      });
    }
    if (!found) return null;
    snappedOf.set(found.route, found.snapped);
    return unstub(found.route);
  };
  // Move a loop's via points off dead ends, so it has no ride-in-ride-back
  // stubs. Every candidate gets this as it is made: a stub counts as road
  // ridden twice and as length, so a loop is scored and resized without it.
  const unstub = async (r: RouteResult) => {
    let route = r;
    let snapped = snappedOf.get(r);
    for (let pass = 0; pass < 3 && snapped; pass++) {
      const now = route;
      const moved = snapped.slice(1, -1).map((v) => spurBase(now.coords, v));
      if (!moved.some(Boolean)) break;
      const next = snapped.slice(1, -1).map((v, n) => moved[n] ?? v);
      const a = await ghRoute([start, ...next, start], model, undefined, false, true);
      if (!a.route || a.route.repeatedKm >= route.repeatedKm) break;
      route = a.route;
      snapped = a.snapped;
    }
    if (snapped) snappedOf.set(route, snapped);
    return route;
  };
  // Riders dislike riding a road twice, so repeated distance weighs heavily
  // against missing the time or distance target.
  // When the rider asked for curvy roads, a loop also scores by how much of
  // it runs on four-digit-plus roads, and loses for one- and two-digit highway.
  // With the Scenery slider up, a loop also scores by its average scenery.
  const sceneryShare = w.scenery / 1000;
  const curvyShare = w.curvy / 1000;
  const ridden = riddenSeen();
  const score = (r: RouteResult) => {
    const km = Math.max(1, r.km);
    const good = (r.kmByDigits[3] + r.kmByDigits[4]) / km;
    const highway = r.kmByDigits[1] / km;
    return (
      Math.abs(measure(r) - goal) / goal +
      (4 * r.repeatedKm) / km -
      curvyShare * 0.6 * good +
      curvyShare * 0.3 * highway -
      sceneryShare * 1.5 * ((r.scenery ?? 0) / 10) +
      // "Another loop": road already shown counts against it, hard past the limit
      (seen ? 3 * Math.max(0, sameShare(r, seen) - SAME_MAX) + 0.3 * sameShare(r, seen) : 0) +
      // "New roads for me": road the rider has ridden before counts against it. Softer than
      // "Another loop": round home most roads are ridden, and the loop must still fit the target.
      (ridden ? RIDDEN_WEIGHT * sameShare(r, ridden) : 0)
    );
  };

  type Candidate = { heading: number; clockwise: boolean; radius: number; r: RouteResult };
  const keep = (list: { heading: number; clockwise: boolean; radius: number; r: RouteResult | null }[]) =>
    list.filter((c): c is Candidate => c.r !== null);

  const radius0 = guessKm / (DETOUR * 2 * Math.PI);
  let pool = keep(
    (
      await mostOf(
        [0, 1, 2, 3, 4, 5, 6, 7].map((i) => async () => {
          // "Another loop" steps through the three best loops of one set of
          // directions, then turns the whole set by a third of a step.
          const heading = (Math.floor(seed / 3) * 15 + i * 45) % 360;
          const clockwise = i % 2 === 0;
          const r = await loop(radius0, heading, clockwise);
          return r && { heading, clockwise, radius: radius0, r };
        }),
      )
    ).filter((c) => c !== null),
  ).sort((a, b) => score(a.r) - score(b.r));
  // "Another loop" and none of these is new enough: a second ring, between
  // the first one's directions and turning the other way, a size off.
  const fresh = (c: Candidate) => sameShare(c.r, seen) <= SAME_MAX;
  // "New roads for me" always takes the second ring too, and the engine's own
  // round trips: more shapes to choose from means more chance of new road.
  if ((seen && !pool.some(fresh)) || ridden) {
    const more = keep(
      (
        await mostOf(
          [0, 1, 2, 3, 4, 5, 6, 7].map((i) => async () => {
            const heading = (Math.floor(seed / 3) * 15 + 22.5 + i * 45) % 360;
            const clockwise = i % 2 === 1;
            const radius = radius0 * (i % 4 < 2 ? 0.85 : 1.15);
            const r = await loop(radius, heading, clockwise);
            return r && { heading, clockwise, radius, r };
          }),
        )
      ).filter((c) => c !== null),
    );
    pool = [...pool, ...more].sort((a, b) => score(a.r) - score(b.r));
  }
  if (ridden) {
    // The engine's round trip: a random loop of about this length, one per seed.
    // On curvy settings its loops come out about 1.3x the length asked (measured
    // 2026-12-14 from six towns), so it is asked for less, and asked once more,
    // scaled, when the first answer still misses the target by over 10 %.
    const native = async (i: number) => {
      const ask = async (km: number) =>
        (
          await ghRoute([start], model, undefined, false, false, {
            algorithm: 'round_trip',
            'round_trip.distance': Math.round(km * 1000),
            'round_trip.seed': seed * 6 + i,
          }).catch(() => ({ route: null }))
        ).route;
      const firstKm = guessKm / 1.45;
      let r = await ask(firstKm);
      if (r && Math.abs(measure(r) - goal) / goal > 0.1) {
        const again = await ask(firstKm * Math.min(2, Math.max(0.5, goal / measure(r))));
        if (again && score(again) < score(r)) r = again;
      }
      // heading below zero and radius 0: not one of the ring's loops, so not resized there
      return r && { heading: -1 - i, clockwise: false, radius: 0, r };
    };
    const natives = keep((await mostOf([0, 1, 2, 3, 4, 5].map((i) => () => native(i)))).filter((c) => c !== null));
    pool = [...pool, ...natives].sort((a, b) => score(a.r) - score(b.r));
  }
  if (!pool.length) return null;

  // Resize the best loops toward the target, three rounds.
  for (let round = 0; round < 3; round++) {
    const resized = keep(
      (
        await mostOf(
          (seen && pool.some(fresh) ? pool.filter(fresh) : pool).filter((c) => c.radius > 0).slice(0, 4).map((c) => async () => {
            const radius = c.radius * Math.min(2, Math.max(0.5, goal / measure(c.r)));
            const r = await loop(radius, c.heading, c.clockwise);
            return r && { ...c, radius, r };
          }),
        )
      ).filter((c) => c !== null),
    );
    pool = [...resized, ...pool].sort((a, b) => score(a.r) - score(b.r));
    if (Math.abs(measure(pool[0].r) - goal) / goal < 0.04 && (!seen || fresh(pool[0]))) break;
  }
  // Up to three different loops, best first, none far off the target and
  // none repeating much road; the first is ridden, the others are shown
  // beside it to pick from.
  const key = (r: RouteResult) => r.roads.slice(0, 4).map((x) => x.ref).join(',');
  const fiveOf = (list: Candidate[]) => {
    const distinct: Candidate[] = [];
    for (const c of list) {
      if (distinct.length && Math.abs(measure(c.r) - goal) / goal > 0.15) continue;
      if (!distinct.some((d) => d.heading === c.heading || key(d.r) === key(c.r))) distinct.push(c);
      if (distinct.length === 5) break;
    }
    return distinct;
  };
  const finish = (picks: Candidate[]) => {
    const kept = picks.map((c) => c.r).filter((r, n) => n === 0 || r.repeatedKm <= Math.max(3, 0.02 * r.km)).slice(0, 3);
    const [first, ...rest] = kept;
    const mark = (r: RouteResult) => ({ ...r, ...(seen ? { same: sameShare(r, seen) } : {}), ...newOf(r) });
    return { ...mark(first), ...(rest.length ? { others: rest.map(mark) } : {}) };
  };
  // "Another loop" after loops already shown: the best ones new enough, or,
  // when there is none, the least shared one, marked with how much it shares.
  if (seen) {
    // Near the length asked for comes first; a loop far off it is not "another loop".
    const near = pool.filter((c) => Math.abs(measure(c.r) - goal) / goal <= 0.25);
    const from = near.length ? near : pool;
    const fine = fiveOf(from.filter(fresh));
    if (fine.length) return finish(fine);
    return finish([from.reduce((a, b) => (sameShare(b.r, seen) < sameShare(a.r, seen) ? b : a))]);
  }
  const distinct = fiveOf(pool);
  if (!distinct.length) return finish([pool[0]]);
  // the seed (from a saved or kept ride) says which of the three was ridden
  const at = seed % distinct.length;
  return finish([...distinct.slice(at), ...distinct.slice(0, at)]);
}

// A loop from `start` through the places the rider chose, in order, and home.
// Sent straight from place to place, the way home is often the way out, and
// a town at the end of a peninsula is left by the road it was reached on. So
// a leg can be bowed out to either side, by four sizes, through one shaping
// point: first the leg home, then, while road is still ridden twice, up to
// two legs before it. The loop that repeats the least road and best fits the
// target wins; without a target, the shortest of those that repeat little.
export async function routeLoopThrough(
  start: LonLat,
  places: LonLat[],
  target: Target | null,
  w: Weights,
  gravel: Gravel,
  seed: number,
  avoid: LonLat[][] = [],
): Promise<(RouteResult & { others?: RouteResult[] }) | null> {
  const seen = seenIndex(avoid);
  const ends = [start, ...places, start];
  // shapes[j] is the shaping point on the leg from ends[j] to ends[j + 1]
  const line = (shapes: (LonLat | null)[]) => ends.flatMap((p, j) => (shapes[j] ? [p, shapes[j]!] : [p]));
  const none: (LonLat | null)[] = ends.map(() => null);
  const direct = await routeVia(line(none), w, gravel, undefined, places);
  if (!direct) return null;

  const byTime = target?.hours != null;
  const goal = target ? (byTime ? target.hours! : target.km!) : 0;
  const score = (r: RouteResult) =>
    (4 * r.repeatedKm) / Math.max(1, r.km) +
    (target ? Math.abs((byTime ? r.hours : r.km) - goal) / goal : (0.5 * (r.km - direct.km)) / Math.max(1, direct.km)) +
    (seen ? 3 * Math.max(0, sameShare(r, seen) - SAME_MAX) + 0.3 * sameShare(r, seen) : 0);
  const tooMuch = (r: RouteResult) => r.repeatedKm > Math.max(3, 0.02 * r.km);

  let best = { r: direct, shapes: none };
  const pool: RouteResult[] = [direct];
  const lastLeg = ends.length - 2;
  for (let leg = lastLeg; leg >= 1 && leg > lastLeg - 3; leg--) {
    if (leg !== lastLeg && !tooMuch(best.r) && sameShare(best.r, seen) <= SAME_MAX) break;
    const [a, b] = [ends[leg], ends[leg + 1]];
    const legKm = haversineKm(a, b);
    if (legKm < 3) continue;
    const mid: LonLat = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const along = (Math.atan2((b[0] - a[0]) * Math.cos((mid[1] * Math.PI) / 180), b[1] - a[1]) * 180) / Math.PI;
    const held = best.shapes;
    const tried = await Promise.all(
      [1, -1].flatMap((side) =>
        [0.2, 0.4, 0.65, 1].map(async (f) => {
          const p = offset(mid, legKm * f, along + 90 * side);
          const shapes = held.slice();
          shapes[leg] = (w.curvy >= 200 && nearestGoodRoad(p, Math.min(legKm * 0.15, 20), !!gravel)) || p;
          const r = await routeVia(line(shapes), w, gravel, undefined, places).catch(() => null);
          return r && { r, shapes };
        }),
      ),
    );
    for (const c of tried) {
      if (!c) continue;
      pool.push(c.r);
      if (score(c.r) < score(best.r)) best = c;
    }
  }
  pool.sort((x, y) => score(x) - score(y));
  // After loops already shown: the best one new enough, else the least
  // shared one (the places may leave no other way), marked with its share.
  if (seen) {
    const pick = pool.find((r) => sameShare(r, seen) <= SAME_MAX) ?? pool.reduce((a, b) => (sameShare(b, seen) < sameShare(a, seen) ? b : a));
    return { ...pick, same: sameShare(pick, seen) };
  }
  // The three best that are different loops: the first is ridden, the others shown beside it.
  const distinct: RouteResult[] = [];
  for (const r of pool) {
    if (!distinct.some((d) => Math.abs(d.km - r.km) < 1 && Math.abs(d.repeatedKm - r.repeatedKm) < 1)) distinct.push(r);
    if (distinct.length === 3) break;
  }
  const at = seed % distinct.length;
  const [first, ...rest] = [...distinct.slice(at), ...distinct.slice(0, at)];
  return rest.length ? { ...first, others: rest } : first;
}

// A route that follows a recorded or downloaded track (GPX). Points are taken
// along the track about every 2 km and the roads are routed through them in
// order, gravel allowed, so the result holds the track's line and gets turn
// instructions. A point with no road near it on our map (a footpath, a ford,
// a stretch outside the map) is dropped and the route bridges the gap.
export async function routeTrack(track: LonLat[], rough = false): Promise<RouteResult | null> {
  const gravel: Gravel = rough ? 'rough' : true;
  const along = [0];
  for (let i = 1; i < track.length; i++) along.push(along[i - 1] + haversineKm(track[i - 1], track[i]));
  const total = along[along.length - 1];
  const count = Math.min(250, Math.max(2, Math.round(total / 2) + 1));
  let pts: LonLat[] = [];
  let k = 0;
  for (let n = 0; n < count; n++) {
    const at = (total * n) / (count - 1);
    while (k < along.length - 1 && along[k + 1] < at) k++;
    pts.push(track[Math.min(track.length - 1, along[k + 1] - at < at - along[k] ? k + 1 : k)]);
  }
  pts = pts.filter((p, n) => n === 0 || haversineKm(p, pts[n - 1]) > 0.05);
  const w: Weights = { fast: 1000, curvy: 0, scenery: 0, sights: 0 };
  const model = await modelFor(pts[0], w, gravel);
  for (let attempt = 0; attempt < 25 && pts.length >= 2; attempt++) {
    const found = await ghRoute(pts, model);
    if (found.route) return (await routeVia(pts, w, gravel).catch(() => null)) ?? found.route;
    if (found.unsnapped == null) return null;
    pts.splice(found.unsnapped, 1);
  }
  return null;
}
