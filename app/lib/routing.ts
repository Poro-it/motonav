import { AsyncLocalStorage } from 'node:async_hooks';
import { buildCustomModel, type Gravel, type Weights } from './model';
import { nearestGoodRoad, scenicRoadNear } from './goodRoads';

// One routing engine holds every country: a ride can cross any border, and
// the engine reads from disk only the parts of the map a ride touches.
// The rule: a new country is for admins only until Sami says it opens. So a
// country is closed unless it carries `open: true`; leaving the flag out of a
// new entry keeps it closed. For a rider without all maps the roads of a
// closed country do not exist: the engine is told so with every request.
const ENGINE = process.env.GRAPHHOPPER_URL ?? 'http://localhost:8989';
// `name` is the one in the data file names, `code` the engine's country code.
const COUNTRIES: { name: string; code: string; open?: true }[] = [
  { name: 'estonia', code: 'EST', open: true },
  { name: 'latvia', code: 'LVA', open: true },
  { name: 'lithuania', code: 'LTU', open: true },
  { name: 'finland', code: 'FIN', open: true },
  { name: 'sweden', code: 'SWE' },
  { name: 'norway', code: 'NOR' },
  { name: 'denmark', code: 'DNK' },
];
const CLOSED = COUNTRIES.filter((c) => !c.open);
// Countries that are not open; their data files carry the name.
export const CLOSED_COUNTRIES = CLOSED.map((c) => c.name);
const CLOSED_RULE = CLOSED.length ? { if: CLOSED.map((c) => `country == ${c.code}`).join(' || '), multiply_by: '0' } : null;
const listed = (names: string[]) => {
  const n = names.map((c) => c[0].toUpperCase() + c.slice(1));
  return n.length > 1 ? `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}` : n[0] ?? '';
};

const access = new AsyncLocalStorage<{ allMaps: boolean; patient?: boolean; bypassTowns?: boolean }>();
// Runs `fn` for a rider who may (or may not) use the regions that are not open.
// `patient`: the rider waits for a plan however long it takes (lib/planJobs.ts).
export const withMapAccess = <T>(allMaps: boolean, fn: () => Promise<T>, patient = false) => access.run({ allMaps, patient }, fn);
const allMaps = () => access.getStore()?.allMaps === true;
// For the rest of this plan, routes go round built-up areas where a way round
// exists. An Iron Butt ride asks for it: a town costs a few minutes on paper
// and far more in lights, crossings, traffic and speed traps.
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
// The countries this rider may use, for a message.
export const mapsOpenText = () => listed(COUNTRIES.filter((c) => c.open || allMaps()).map((c) => c.name));
export const closedText = () => listed(CLOSED_COUNTRIES).replace(/ and ([^ ]+)$/, ' or $1');
// True when a country's data (fuel stations, places) is for this rider.
export const countryOpen = (country: string) => allMaps() || !CLOSED_COUNTRIES.includes(country);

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
const LANDS = [['estonia', 'latvia', 'lithuania'], ['finland', 'sweden', 'norway', 'denmark']];
export async function landAt(p: LonLat): Promise<string[]> {
  const code = await countryAt(p);
  const name = COUNTRIES.find((c) => c.code === code)?.name ?? (p[1] >= 59.75 ? 'finland' : 'estonia');
  return (LANDS.find((l) => l.includes(name)) ?? []).filter(countryOpen);
}

// True when `p` lies in a country this rider may not use yet.
export async function mapClosedAt(p: LonLat): Promise<boolean> {
  if (allMaps() || !CLOSED.length) return false;
  const code = await countryAt(p);
  return CLOSED.some((c) => c.code === code);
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
const modelFor = async (_start: LonLat, w: Weights, gravel: Gravel) => {
  const model = buildCustomModel(w, gravel, await isScored(ENGINE));
  if (access.getStore()?.bypassTowns) model.priority.push(...TOWN_RULES);
  if (!allMaps() && CLOSED_RULE) model.priority.push(CLOSED_RULE);
  return model;
};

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
  // Average scenery score 0..10 over the route, or null on a map without scores.
  scenery: number | null;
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

function offset(p: LonLat, km: number, bearingDeg: number): LonLat {
  const b = (bearingDeg * Math.PI) / 180;
  return [
    p[0] + (km * Math.sin(b)) / (111.32 * Math.cos((p[1] * Math.PI) / 180)),
    p[1] + (km * Math.cos(b)) / 110.57,
  ];
}

// Engines whose map was built before the rough-track profile existed.
const noRough = new Set<string>();

async function ghRoute(points: LonLat[], customModel: { rough?: boolean } & object, heading?: number, retried = false): Promise<Attempt> {
  let res: Response;
  const { rough, ...model } = customModel;
  const engine = ENGINE;
  const profile = rough && !noRough.has(engine) ? 'moto_rough' : 'moto';
  const scored = await isScored(engine);
  try {
    res = await fetch(`${engine}/route`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // a long curvy ride over a ferry searches most of the map: about 40 s
      signal: AbortSignal.timeout(access.getStore()?.patient ? 600000 : 55000),
      body: JSON.stringify({
        profile,
        points,
        points_encoded: false,
        instructions: true,
        locale: 'en',
        pass_through: points.length > 2,
        // The way the rider is moving, so a reroute does not start with a U-turn.
        ...(heading != null ? { headings: [heading], heading_penalty: 120 } : {}),
        details: ['edge_id', 'street_ref', 'max_length', ...(scored ? ['max_height'] : [])],
        custom_model: model,
      }),
    });
  } catch (e) {
    throw new Error((e as Error)?.name === 'TimeoutError' ? 'ROUTING_SLOW' : 'ROUTING_DOWN');
  }
  const data = await res.json().catch(() => null);
  if (profile === 'moto_rough' && res.status === 400 && /profile/i.test(data?.message ?? '') && !data?.paths) {
    noRough.add(engine); // an older map: ride without the rough tracks
    return ghRoute(points, model, heading);
  }
  const path = data?.paths?.[0];
  // A point just past the map's outermost road (North Cape is a few metres
  // beyond the northernmost one) is refused as out of bounds, though a road
  // is right there: it is moved onto that road and the route asked again.
  const out = !path && /Point (\d+) is out of bounds/.exec(data?.message ?? '');
  if (out && !retried) {
    const moved = await nearestRoad(points[Number(out[1])]);
    if (moved) return ghRoute(points.map((p, n) => (n === Number(out[1]) ? moved : p)), customModel, heading, true);
  }
  if (!res.ok || !path) {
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
  // Walk outward both ways by distance while the road ridden in is the road
  // ridden out. By distance, not point by point: the two legs of a stub
  // rarely have their points in the same places.
  const walker = (tip: number, dir: 1 | -1) => {
    let n = tip;
    let done = 0; // km walked to coords[n]
    return (km: number): LonLat | null => {
      while (n + dir >= 0 && n + dir < coords.length) {
        const seg = haversineKm(coords[n], coords[n + dir]);
        if (done + seg >= km) {
          const t = seg ? (km - done) / seg : 0;
          return [coords[n][0] + (coords[n + dir][0] - coords[n][0]) * t, coords[n][1] + (coords[n + dir][1] - coords[n][1]) * t];
        }
        done += seg;
        n += dir;
      }
      return null;
    };
  };
  // The route does not always turn back at the via point itself: it may ride
  // on to the next junction first. So every point within 1.5 km along the
  // route is tried as the turn-back point, and the longest stub wins.
  const STEP = 0.03;
  let lengthKm = 0;
  let base: LonLat | null = null;
  const tryTip = (tip: number) => {
    const back = walker(tip, -1);
    const ahead = walker(tip, 1);
    let len = 0;
    let at: LonLat | null = null;
    for (let km = STEP; km < 60; km += STEP) {
      const a = back(km);
      const b = ahead(km);
      if (!a || !b || haversineKm(a, b) > 0.015) break;
      len = km;
      at = a;
    }
    if (len > lengthKm) {
      lengthKm = len;
      // a little before the stub begins, on the road ridden in: a via point
      // there is passed straight through, with no turn-back left at all
      base = back(len + 0.06) ?? at;
    }
  };
  for (const dir of [1, -1]) {
    let gone = 0;
    for (let n = k; n > 0 && n < coords.length - 1 && gone < 1.5; n += dir) {
      if (n !== k || dir === 1) tryTip(n);
      gone += haversineKm(coords[n], coords[n + dir]);
    }
  }
  return lengthKm > 0.15 && base ? { base, km: lengthKm } : null;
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

// Round trip: lay a ring of three via points beside the start, in several
// compass directions, and keep the loop that hits the target and repeats the
// least road. A via point that lands in the sea is pulled toward the start.
export async function routeRoundTrip(
  start: LonLat,
  target: Target,
  w: Weights,
  gravel: Gravel,
  seed: number,
): Promise<RouteResult | null> {
  const model = await modelFor(start, w, gravel);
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
    let found: { route: RouteResult; snapped: LonLat[] } | null = null;
    for (let attempt = 0; attempt < 4 && !found; attempt++) {
      const a = await ghRoute([start, ...via, start], model);
      if (a.route) {
        found = a;
        break;
      }
      const i = a.unsnapped;
      if (i == null || i < 1 || i > 3) return null;
      const v = via[i - 1];
      via[i - 1] = [v[0] + (start[0] - v[0]) * 0.35, v[1] + (start[1] - v[1]) * 0.35];
    }
    if (!found) return null;

    // Move via points off dead ends, so the loop has no ride-in-ride-back stubs.
    for (let pass = 0; pass < 3; pass++) {
      const moved = found.snapped.slice(1, -1).map((v) => spurBase(found!.route.coords, v));
      if (!moved.some(Boolean)) break;
      const next = found.snapped.slice(1, -1).map((v, n) => moved[n] ?? v);
      const a = await ghRoute([start, ...next, start], model);
      if (!a.route || a.route.repeatedKm >= found.route.repeatedKm) break;
      found = a;
    }
    return found.route;
  };
  // Riders dislike riding a road twice, so repeated distance weighs heavily
  // against missing the time or distance target.
  // When the rider asked for curvy roads, a loop also scores by how much of
  // it runs on four-digit-plus roads, and loses for one- and two-digit highway.
  // With the Scenery slider up, a loop also scores by its average scenery.
  const sceneryShare = w.scenery / 1000;
  const curvyShare = w.curvy / 1000;
  const score = (r: RouteResult) => {
    const km = Math.max(1, r.km);
    const good = (r.kmByDigits[3] + r.kmByDigits[4]) / km;
    const highway = r.kmByDigits[1] / km;
    return (
      Math.abs(measure(r) - goal) / goal +
      (4 * r.repeatedKm) / km -
      curvyShare * 0.6 * good +
      curvyShare * 0.3 * highway -
      sceneryShare * 1.5 * ((r.scenery ?? 0) / 10)
    );
  };

  type Candidate = { heading: number; clockwise: boolean; radius: number; r: RouteResult };
  const keep = (list: { heading: number; clockwise: boolean; radius: number; r: RouteResult | null }[]) =>
    list.filter((c): c is Candidate => c.r !== null);

  const radius0 = guessKm / (DETOUR * 2 * Math.PI);
  let pool = keep(
    await Promise.all(
      [0, 1, 2, 3, 4, 5, 6, 7].map(async (i) => {
        // "Another loop" steps through the three best loops of one set of
        // directions, then turns the whole set by a third of a step.
        const heading = (Math.floor(seed / 3) * 15 + i * 45) % 360;
        const clockwise = i % 2 === 0;
        return { heading, clockwise, radius: radius0, r: await loop(radius0, heading, clockwise) };
      }),
    ),
  ).sort((a, b) => score(a.r) - score(b.r));
  if (!pool.length) return null;

  // Resize the best loops toward the target, three rounds.
  for (let round = 0; round < 3; round++) {
    const resized = keep(
      await Promise.all(
        pool.slice(0, 4).map(async (c) => {
          const radius = c.radius * Math.min(2, Math.max(0.5, goal / measure(c.r)));
          return { ...c, radius, r: await loop(radius, c.heading, c.clockwise) };
        }),
      ),
    );
    pool = [...resized, ...pool].sort((a, b) => score(a.r) - score(b.r));
    if (Math.abs(measure(pool[0].r) - goal) / goal < 0.04) break;
  }
  // Best loop first; the rider's "Another loop" taps pick the second and
  // third best, as long as they are different loops and not far off target.
  const distinct: Candidate[] = [];
  for (const c of pool) {
    if (distinct.length && Math.abs(measure(c.r) - goal) / goal > 0.15) continue;
    if (distinct.length && c.r.repeatedKm > Math.max(3, 0.02 * c.r.km)) continue;
    const key = (r: RouteResult) => r.roads.slice(0, 4).map((x) => x.ref).join(',');
    if (!distinct.some((d) => d.heading === c.heading || key(d.r) === key(c.r))) distinct.push(c);
    if (distinct.length === 3) break;
  }
  return distinct[seed % distinct.length].r;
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
): Promise<RouteResult | null> {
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
    (target ? Math.abs((byTime ? r.hours : r.km) - goal) / goal : (0.5 * (r.km - direct.km)) / Math.max(1, direct.km));
  const tooMuch = (r: RouteResult) => r.repeatedKm > Math.max(3, 0.02 * r.km);

  let best = { r: direct, shapes: none };
  const pool: RouteResult[] = [direct];
  const lastLeg = ends.length - 2;
  for (let leg = lastLeg; leg >= 1 && leg > lastLeg - 3; leg--) {
    if (leg !== lastLeg && !tooMuch(best.r)) break;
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
  // "Another loop" steps through the three best that are different loops.
  pool.sort((x, y) => score(x) - score(y));
  const distinct: RouteResult[] = [];
  for (const r of pool) {
    if (!distinct.some((d) => Math.abs(d.km - r.km) < 1 && Math.abs(d.repeatedKm - r.repeatedKm) < 1)) distinct.push(r);
    if (distinct.length === 3) break;
  }
  return distinct[seed % distinct.length];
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
