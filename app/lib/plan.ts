// One entry point for planning a route, shared by the app's API and the MCP:
// checks the input, routes it, then adds the stops and the fuel plan.
import { ferriesOn, type FerryLeg } from './ferries';
import { planningRange } from './bike';
import { decodePath } from './pathCode';
import { TOTAL, type Gravel, type Weights } from './model';
import { bearing, measure, pointAt, snap, viaThrough } from './nav';
import { IRON_MAX, IRON_MAX_GAP_KM, IRON_MIN, IRON_OVER, ironPlan, ironRide, type IronPlan } from './ironbutt';
import type { Level } from './mapAccess';
import { roadEvents } from './roadEvents';
import { boxOf, closedGround, eventsOnRoute, type RouteEvent } from './roadEventsOn';
import { fuelStations, planFuel, poisAlong, type FuelPlan, type Poi } from './pois';
import { bypassTowns, closedText, landAt, mapClosedAt, mapsOpenText, offEveryMap, searchGaveUp, spurKm, withMapAccess, avoidGround, preferNewRoads, shunRoads, routeAtoB, routeLoopThrough, routeOutbound, routeRoundTrip, routeTrack, routeVia, type LonLat, type RouteResult } from './routing';

// A stop the rider added to the route; `alongKm` is where the route reaches it.
export type RouteStop = { name: string; kind: string; lon: number; lat: number; alongKm: number };
// `followedPct`: for a route made from an imported track, how much of the track the roads could follow.
export type PlannedRoute = RouteResult & { others?: PlannedRoute[]; events?: RouteEvent[]; wentRound?: number; ferries?: FerryLeg[]; pois: Poi[]; fuel: FuelPlan & { planKm: number }; stops: RouteStop[]; ironbutt?: IronPlan; followedPct?: number; exact?: boolean; walkM?: number };
export type PlanOutcome = { route: PlannedRoute } | { error: string; status: number };
const TOO_LONG = { error: 'This ride took too long to plan. Move the sliders toward Fast, or plan it in two parts.', status: 504 };

export const isPoint = (p: unknown): p is LonLat =>
  Array.isArray(p) &&
  p.length === 2 &&
  p.every((n) => typeof n === 'number' && Number.isFinite(n)) &&
  Math.abs(p[0]) <= 180 &&
  Math.abs(p[1]) <= 90;

export const num = (v: unknown, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null;

const MAX_VIA = 30;
export const MAX_TRACK_KM = 600;
const MAX_TRACK_POINTS = 60000;
const EXACT_KMH = 40; // ride time on a track taken as drawn
const kmBetween = (a: LonLat, b: LonLat) => Math.hypot((b[0] - a[0]) * 111.32 * Math.cos((a[1] * Math.PI) / 180), (b[1] - a[1]) * 110.57);
const MAX_STOPS = 10;
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// `fills` are stations the route is sent through: the fuel plan stops there.
function withStops(route: RouteResult, bike: any, fills: LonLat[], stops: Omit<RouteStop, 'alongKm'>[]): PlannedRoute {
  const pois = poisAlong(route.coords);
  // a highway route is planned with the bike's shorter fast-riding range
  const fullKm = planningRange(num(bike?.rangeKm, 50, 2000) ?? 600, num(bike?.fastRangeKm, 50, 2000), route.hours > 0 ? route.km / route.hours : 0);
  const reserve = num(bike?.reservePct, 0, 60) ?? 20;
  // an Iron Butt ride needs a fuel receipt at least every 563 km, whatever the tank holds
  const planKm = Math.min(fullKm * (1 - reserve / 100), num(bike?.maxGapKm, 50, 2000) ?? Infinity);
  // Distance already ridden on this tank, when a ride is rerouted part-way.
  const usedKm = num(bike?.usedKm, 0, 5000) ?? 0;
  // preferred fuel chains, matched against station names
  const brands: string[] = Array.isArray(bike?.brands)
    ? bike.brands.filter((b: unknown) => typeof b === 'string' && /^[a-z0-9 ]{2,20}$/.test(b)).slice(0, 12)
    : [];
  const along = stops.length ? measure(route.coords) : [];
  let from = 0; // stops are in riding order: each is looked for after the one before
  const ferries = ferriesOn(route);
  return {
    ...route,
    ...(ferries.length ? { ferries } : {}),
    pois,
    fuel: { ...planFuel(pois, route.km, planKm, fullKm, usedKm, fills, brands), planKm: Math.round(planKm) },
    stops: stops.map((s) => {
      const hit = snap(route.coords, along, [s.lon, s.lat], from, Infinity);
      from = hit?.alongKm ?? from;
      return { ...s, alongKm: Math.round((hit?.alongKm ?? 0) * 10) / 10 };
    }),
  };
}

// `level`: which countries the rider may use (lib/mapAccess.ts).
// `patient`: no hurry, the rider is told the plan is a long one.
// `left`: fires when the rider has stopped waiting; the planning then ends.
// The reported road events on a line, in riding order.
async function eventsFor(coords: LonLat[]): Promise<RouteEvent[]> {
  return eventsOnRoute(coords, (await roadEvents(boxOf(coords), 5000)).events).slice(0, 200);
}

// `ridden`: the rider's own ridden roads, for "New roads for me" (loops prefer the others).
export async function planRoute(body: any, level: Level = 'public', patient = false, left?: AbortSignal, ridden: LonLat[][] = []): Promise<PlanOutcome> {
  return withMapAccess(level, async () => {
    if (ridden.length) preferNewRoads(ridden);
    const first = Array.isArray(body?.track) ? body.track[0] : body?.start;
    const points = [first, body?.end].filter((p) => Array.isArray(p) && p.length === 2 && p.every((v: unknown) => typeof v === 'number' && Number.isFinite(v)));
    for (const p of points) {
      const which = p === first ? 'start' : 'destination';
      if (await offEveryMap(p as LonLat)) return { error: `The ${which} is outside the maps. MotoNav has ${mapsOpenText()} for now.`, status: 404 };
      if (await mapClosedAt(p as LonLat)) return { error: `The ${which} is in ${closedText()}. That map is not open yet: MotoNav has ${mapsOpenText()} for now.`, status: 403 };
    }
    // On trial, admins only: roads the rider asked to avoid.
    const shun = level === 'admin' && body?.shun && typeof body.shun === 'object' ? body.shun : null;
    if (shun) shunRoads({ toll: shun.toll === true, ferries: shun.ferries === true, motorways: shun.motorways === true, main: shun.main === true });
    let done = await plan(body);
    // On trial, admins only: what the road authorities report on this route. A road that is shut
    // completely is planned round, once; everything else is listed for the rider and spoken on the ride.
    if (level === 'admin' && 'route' in done) {
      try {
        let on = await eventsFor(done.route.coords);
        // not the ground the rider stands on or is going to: a closure there would leave no way at all
        const fixed = [body?.start, body?.end, ...(Array.isArray(body?.via) ? body.via : []), ...(Array.isArray(body?.points) ? body.points : [])].filter(isPoint) as LonLat[];
        const shut = on.filter((e) => e.blocks && (!e.from || Date.parse(e.from) <= Date.now()) && !fixed.some((p) => kmBetween(p, [e.lon, e.lat]) < 0.3)).slice(0, 12);
        if (shut.length && !body?.track && shun?.closures !== false) {
          const all = await roadEvents(boxOf(done.route.coords), 5000);
          const ids = new Set(shut.map((e) => e.id));
          avoidGround(all.events.filter((e) => ids.has(e.id)).map(closedGround));
          const again = await plan(body);
          avoidGround([]);
          if ('route' in again) {
            done = again;
            on = await eventsFor(again.route.coords);
            again.route.wentRound = shut.length;
          }
        }
        if ('route' in done) {
          done.route.events = on;
          for (const o of done.route.others ?? []) o.events = await eventsFor(o.coords);
        }
      } catch (e) {
        console.error('road events left out of this plan:', e instanceof Error ? e.message : e);
      }
    }
    // A place the roads do not reach (a cape, a hut, a beach): the ride ends
    // on the nearest road and the rider is told how far the walk is.
    if ('route' in done && body?.mode === 'ab' && !body?.ironbutt && !body?.track && points.length === 2) {
      const [end, last] = [body.end as LonLat, done.route.coords[done.route.coords.length - 1]];
      const m = Math.hypot((end[0] - last[0]) * Math.cos((end[1] * Math.PI) / 180) * 111320, (end[1] - last[1]) * 110570);
      if (m >= 150) done.route.walkM = Math.round(m / 10) * 10;
    }
    return done;
  }, patient, left);
}

// "Another loop": the loops already shown, as encoded lines (lib/pathCode).
// At most 12, each at most 20,000 points.
function shownLoops(body: any): LonLat[][] {
  if (!Array.isArray(body?.avoid)) return [];
  return body.avoid
    .filter((x: unknown): x is string => typeof x === 'string' && x.length < 200_000)
    .slice(-12)
    .map((x: string) => decodePath(x))
    .filter((p: LonLat[]) => p.length > 1);
}

async function plan(body: any): Promise<PlanOutcome> {
  const w = body?.weights ?? {};
  const weights: Weights = {
    fast: num(w.fast, 0, TOTAL) ?? 0,
    scenery: num(w.scenery, 0, TOTAL) ?? 0,
    curvy: num(w.curvy, 0, TOTAL) ?? 0,
    sights: num(w.sights, 0, TOTAL) ?? 0,
  };
  // `rough` adds the grade 4 and 5 forest tracks; it only counts with gravel on.
  const gravel: Gravel = body?.gravel === true ? (body?.rough === true ? 'rough' : true) : false;

  // An imported track (GPX): the roads are made to follow its line.
  if (Array.isArray(body?.track)) {
    const track: LonLat[] = body.track.filter(isPoint).slice(0, MAX_TRACK_POINTS);
    if (track.length < 2) return { error: 'The track has no line to follow', status: 400 };
    let lengthKm = 0;
    for (let i = 1; i < track.length; i++) lengthKm += kmBetween(track[i - 1], track[i]);
    if (lengthKm > MAX_TRACK_KM * 1.05) return { error: `A track is followed ${MAX_TRACK_KM} km at a time`, status: 400 };
    // "As drawn": the line of the file is the route, off the road map too.
    // No roads are asked, so there are no turns to call and no road speeds:
    // time is counted at EXACT_KMH.
    if (body?.exact === true) {
      const bbox: [number, number, number, number] = [180, 90, -180, -90];
      for (const p of track) {
        bbox[0] = Math.min(bbox[0], p[0]);
        bbox[1] = Math.min(bbox[1], p[1]);
        bbox[2] = Math.max(bbox[2], p[0]);
        bbox[3] = Math.max(bbox[3], p[1]);
      }
      const km = Math.round(lengthKm * 10) / 10;
      const asDrawn: RouteResult = {
        coords: track,
        km,
        hours: lengthKm / EXACT_KMH,
        repeatedKm: 0,
        bbox,
        roads: [],
        kmByDigits: [km, 0, 0, 0, 0],
        unpaved: [[0, Math.round(km * 10) / 10]], // a track as drawn: taken as off the tarmac throughout
        scenery: null,
        steps: [
          { at: 0, sign: 0, name: '', ref: '' },
          { at: track.length - 1, sign: 4, name: '', ref: '' },
        ],
      };
      return { route: { ...withStops(asDrawn, body.bike, [], []), followedPct: 100, exact: true } };
    }
    let found: RouteResult | null;
    try {
      found = await routeTrack(track, body?.rough === true);
    } catch {
      return { error: 'Routing engine is not running', status: 503 };
    }
    if (!found) return { error: `No roads on the maps follow this track (MotoNav has ${mapsOpenText()} for now)`, status: 404 };
    // How much of the track lies within 60 m of the route, sampled every 200 m.
    const routeAlong = measure(found.coords);
    let seen = 0;
    let near = 0;
    let lastKm = 0;
    let since = 0;
    for (let i = 1; i < track.length; i++) {
      since += kmBetween(track[i - 1], track[i]);
      if (since < 0.2) continue;
      since = 0;
      seen++;
      const hit = snap(found.coords, routeAlong, track[i], lastKm - 3, lastKm + 25) ?? snap(found.coords, routeAlong, track[i], 0, Infinity);
      if (hit && hit.offM <= 60) {
        near++;
        lastKm = hit.alongKm;
      }
    }
    return { route: { ...withStops(found, body.bike, [], []), followedPct: seen ? Math.round((near / seen) * 100) : 100 } };
  }
  if (!isPoint(body?.start)) return { error: 'Set a start point', status: 400 };

  const via: LonLat[] = Array.isArray(body?.via) ? body.via.filter(isPoint).slice(0, MAX_VIA) : [];
  // An Iron Butt ride is planned out and back on fast roads from the start.
  const iron = ironRide(body?.ironbutt);
  if (iron && body?.throughTowns !== true) bypassTowns(); // `throughTowns` is for comparing plans in tests
  // With a destination it is ridden one way, A to B; without, out and home again.
  const ironOneWay = !!iron && body.mode === 'ab';
  const round = body.mode === 'round' || (!!iron && !ironOneWay);
  // Every extra stop costs clock time, so the preferred fuel chains are left out here.
  const bike = iron ? { ...body.bike, maxGapKm: IRON_MAX_GAP_KM, brands: [] } : body.bike;
  const TURN = 'Turn point: ';
  const ORIGIN = 'Start and finish: ';
  const FINISH = 'Finish: ';
  const START = 'Start: ';
  const heading = num(body.heading, 0, 360) ?? undefined;
  // Stops the rider added. The caller has already put them among `via`;
  // here they are named, and the fuel stations among them count as fills.
  const stops: Omit<RouteStop, 'alongKm'>[] = (Array.isArray(body?.stops) ? body.stops : [])
    .filter((s: any) => isPoint([s?.lon, s?.lat]))
    .slice(0, MAX_STOPS)
    .map((s: any) => ({ name: text(s.name, 60), kind: text(s.kind, 20), lon: s.lon, lat: s.lat }));
  const userFills: LonLat[] = stops.filter((s) => s.kind === 'fuel').map((s) => [s.lon, s.lat]);
  // Route points: places the rider wants the ride to pass, in this order.
  // (`via` above is the finished line of an earlier plan, held in shape.)
  const through: Omit<RouteStop, 'alongKm'>[] = (Array.isArray(body?.through) ? body.through : [])
    .filter((s: any) => isPoint([s?.lon, s?.lat]))
    .slice(0, MAX_STOPS)
    .map((s: any) => ({ name: text(s.name, 60) || 'Route point', kind: 'place', lon: s.lon, lat: s.lat }));

  // The fuel station nearest to a place, as the crow flies, that the roads
  // really reach: where an Iron Butt ride gets its start or finish receipt.
  // Tries the three nearest within 15 km. `km` is the ride from the place to it.
  const nearestStation = async (p: LonLat, not?: { lon: number; lat: number }) => {
    const kx = 111.32 * Math.cos((p[1] * Math.PI) / 180);
    const dist = (s: { lon: number; lat: number }) => Math.hypot((s.lon - p[0]) * kx, (s.lat - p[1]) * 110.57);
    const near = fuelStations()
      .filter((s) => dist(s) <= 15 && !/[Ѐ-ӿ]/.test(s.name) && !(not && s.lon === not.lon && s.lat === not.lat))
      .sort((a, b) => dist(a) - dist(b))
      .slice(0, 3);
    for (const station of near) {
      if (dist(station) < 0.03) return { station, km: 0 };
      const r = await routeAtoB(p, [station.lon, station.lat], weights, gravel).catch(() => null);
      if (r && r.km < dist(station) * 3 + 2) return { station, km: r.km };
    }
    return null;
  };

  try {
    let route: RouteResult | null;
    const end: LonLat | undefined = round ? body.start : body.end;
    if (via.length) {
      // The caller chose the places to pass; a loop simply returns to the start.
      if (!isPoint(end)) return { error: 'Set a destination', status: 400 };
      route = await routeVia([body.start, ...via, end], weights, gravel, heading, stops.map((x) => [x.lon, x.lat] as LonLat));
      if (!route) return { error: 'No route through these points on the loaded map', status: 404 };
    } else if (iron && ironOneWay) {
      if (!isPoint(body?.end)) return { error: 'Set a destination', status: 400 };
      Object.assign(weights, { fast: TOTAL, scenery: 0, curvy: 0, sights: 0 });
      const direct = await routeAtoB(body.start, body.end, weights, gravel, heading);
      if (!direct) return searchGaveUp() ? TOO_LONG : { error: 'No route between these points on the map', status: 404 };
      // The ride runs from a fuel station to a fuel station: the receipts that
      // start and stop the clock. It starts at the one nearest the start. Its
      // destination is the last fuel station of the ride: the one on the way
      // where the planned distance is reached (the place searched for may lie
      // further on), or, when the way is too short, the last one before its end.
      const near = body.ironStation !== false ? await nearestStation(body.start) : null;
      const first = near?.station;
      const onWay = body.ironStation !== false ? poisAlong(direct.coords).filter((x) => x.kind === 'fuel' && x.offKm <= 1 && x.alongKm > (near?.km ?? 0) + 5) : [];
      const reach = (near?.km ?? 0) + iron.km * IRON_OVER;
      const enough = onWay.filter((x) => x.alongKm >= (near?.km ?? 0) + iron.km * IRON_MIN);
      const last = enough.length
        ? enough.sort((a, b) => Math.abs(a.alongKm - reach) - Math.abs(b.alongKm - reach))[0]
        : onWay.sort((a, b) => b.alongKm - a.alongKm)[0];
      if (first) stops.push({ name: START + (first.name || 'fuel station'), kind: 'fuel', lon: first.lon, lat: first.lat });
      if (last) stops.push({ name: FINISH + (last.name || 'fuel station'), kind: 'fuel', lon: last.lon, lat: last.lat });
      const pts: LonLat[] = [body.start, ...(first ? [[first.lon, first.lat] as LonLat] : []), last ? [last.lon, last.lat] : body.end];
      route = pts.length > 2 || last ? ((await routeVia(pts, weights, gravel, heading, pts.slice(1)).catch(() => null)) ?? direct) : direct;
    } else if (iron) {
      const fast: Weights = { fast: TOTAL, scenery: 0, curvy: 0, sights: 0 };
      Object.assign(weights, fast);
      const seed = Math.floor(num(body.seed, 0, 1e6) ?? 0);
      const total = iron.km * IRON_OVER;
      const minKm = iron.km * IRON_MIN;
      const maxKm = iron.km * IRON_MAX;
      // The fast road out, for the out-and-back shapes. From some places there
      // is none long enough (Oulu: the country ends first); a round trip may
      // still fit, so then only the start is kept, to find a station near it.
      const outbound = await routeOutbound(body.start, total, weights, gravel, seed);
      const out: { coords: LonLat[] } = outbound ?? { coords: [body.start, [body.start[0], body.start[1] + 0.005]] };
      const fuelAll = poisAlong(out.coords).filter((x) => x.kind === 'fuel');
      const fuelOn = fuelAll.filter((x) => x.offKm <= 1);
      // The clock runs from a receipt to a receipt: the ride starts and ends
      // at a fuel station, the first handy one in the riding direction.
      // Optional: the rider may rather start from the door and find receipts on the way.
      const near = body.ironStation !== false ? await nearestStation(body.start) : null;
      const first = near?.station;
      const fromKm = near?.km ?? 0; // ridden before the start receipt: not part of the ride
      const origin = first ? { name: ORIGIN + (first.name || 'fuel station'), kind: 'fuel', lon: first.lon, lat: first.lat } : null;
      const base: LonLat = origin ? [origin.lon, origin.lat] : body.start;
      const outAlong = measure(out.coords);
      const outKm = outAlong[outAlong.length - 1];
      const heading = bearing(out.coords[0], out.coords[out.coords.length - 1]);
      const aside = (p: LonLat, km: number, deg: number): LonLat => {
        const r = (deg * Math.PI) / 180;
        return [p[0] + (km * Math.sin(r)) / (111.32 * Math.cos((p[1] * Math.PI) / 180)), p[1] + (km * Math.cos(r)) / 110.57];
      };

      // One candidate ride: out along the fast road to a fuel station about
      // `turnKm` away (the turnaround needs a receipt), then back. With
      // `sideKm` the way back is pulled that far to one side at a third and
      // two thirds of the way, so it comes home on other roads.
      type Ride = { route: RouteResult; turns: Omit<RouteStop, 'alongKm'>[]; fills: LonLat[]; loop: boolean; first: number };
      // A station inside a town: the first one the road reaches on the way in
      // (within 8 km before it) does the same job without riding to the
      // centre and back. Narva is the case: a station stands at its edge.
      const edgeOf = (st: Poi, onRoad: Poi[]) =>
        st.town ? (onRoad.filter((x) => x.town && x.offKm <= 0.5 && x.alongKm <= st.alongKm && st.alongKm - x.alongKm <= 8).sort((a, b) => a.alongKm - b.alongKm)[0] ?? st) : st;
      const edge = (st: Poi | undefined) => st && edgeOf(st, fuelOn);
      const build = async (turnKm: number, side: number, sideKm: number): Promise<Ride | null> => {
        const want = Math.min(fromKm + turnKm, outKm);
        // up north stations are sparse: one up to 3 km off the road will do
        // a station out of town beats a nearer one in town, by up to 15 km
        const far = (x: Poi) => Math.abs(x.alongKm - want) + (x.town ? 15 : 0);
        const near = (list: Poi[], reach = 30) => list.filter((x) => Math.abs(x.alongKm - want) <= reach).sort((a, b) => far(a) - far(b))[0];
        const station = edge(near(fuelOn)) ?? near(fuelAll) ?? near(fuelAll, 70);
        const spot: LonLat = station ? [station.lon, station.lat] : pointAt(out.coords, outAlong, want).point;
        const at = station?.alongKm ?? want;
        const mids = sideKm ? [2 / 3, 1 / 3].map((f) => aside(pointAt(out.coords, outAlong, fromKm + (at - fromKm) * f).point, sideKm, heading + 90 * side)) : [];
        const pts: LonLat[] = origin ? [body.start, base, spot, ...mids, base] : [body.start, spot, ...mids, body.start];
        const r = await routeVia(pts, weights, gravel, undefined, [base, spot]).catch(() => null);
        return r && { route: r, turns: [{ name: TURN + (station?.name || 'no fuel station here'), kind: station ? 'fuel' : 'turn', lon: spot[0], lat: spot[1] }], fills: station ? [spot] : [], loop: false, first: heading };
      };
      // Each shape is resized until the distance between the receipts is right.
      const fit = async (side: number, sideKm: number) => {
        let turnKm = (total / 2) * (sideKm ? 0.9 : 1);
        let best: Ride | null = null;
        for (let round = 0; round < 4; round++) {
          const c = await build(turnKm, side, sideKm);
          if (!c) break;
          const counted = c.route.km - fromKm;
          if (counted >= minKm && (!best || counted < best.route.km - fromKm)) best = c;
          if (counted >= minKm && counted <= maxKm) break;
          turnKm = Math.min(outKm - fromKm, turnKm * (total / counted));
        }
        return best;
      };
      // A round trip through fuel stations: out one way round the country and
      // home the other, like Lappeenranta - Kajaani - Vaasa - Pori. The corners
      // are picked from stations spread over the map so that the trip is the
      // right length and encloses as much as it can (a wide trip repeats no
      // road); when a trip routes too long or too short, a corner is swapped
      // for one that cuts it shorter or takes it further.
      const loopRides = async (want: 'east' | 'west' | 'any'): Promise<Ride[]> => {
        const kx = 111.32 * Math.cos((base[1] * Math.PI) / 180);
        type Anchor = { lon: number; lat: number; name: string; town: boolean; x: number; y: number };
        const CELLKM = 85;
        const cells = new Map<string, Anchor & { miss: number }>();
        const land = await landAt(base);
        for (const st of fuelStations()) {
          if (!land.includes(st.country)) continue; // over the water, or not open to this rider
          if (/[Ѐ-ӿ]/.test(st.name)) continue; // a station just over the Russian border
          const x = (st.lon - base[0]) * kx;
          const y = (st.lat - base[1]) * 110.57;
          const d = Math.hypot(x, y);
          if (d < 60 || d > total / 2.6) continue;
          const gx = Math.floor(x / CELLKM);
          const gy = Math.floor(y / CELLKM);
          const miss = Math.hypot(x - (gx + 0.5) * CELLKM, y - (gy + 0.5) * CELLKM);
          const key = `${gx},${gy}`;
          const had = cells.get(key);
          if (!had || miss < had.miss) cells.set(key, { ...st, x, y, miss });
        }
        let anchors: Anchor[] = [...cells.values()];
        if (anchors.length > 46) anchors = Array.from({ length: 46 }, (_, n) => anchors[Math.floor((n * anchors.length) / 46)]);
        if (anchors.length < 3) return [];

        // Every trip through three or four of them, corners in order round the
        // trip, with its length guessed from the straight lines.
        type Cand = { pts: Anchor[]; est: number; score: number };
        const cands: Cand[] = [];
        const consider = (set: Anchor[]) => {
          const cx = set.reduce((sum, p) => sum + p.x, 0) / (set.length + 1);
          const cy = set.reduce((sum, p) => sum + p.y, 0) / (set.length + 1);
          const from = Math.atan2(-cy, -cx);
          const turn = (p: Anchor) => (Math.atan2(p.y - cy, p.x - cx) - from + 4 * Math.PI) % (2 * Math.PI);
          const pts = set.slice().sort((p, q) => turn(p) - turn(q));
          let per = 0;
          let area = 0;
          let px = 0;
          let py = 0;
          for (const p of [...pts, { x: 0, y: 0 }]) {
            per += Math.hypot(p.x - px, p.y - py);
            area += px * p.y - p.x * py;
            px = p.x;
            py = p.y;
          }
          const est = per * 1.25;
          const score = Math.abs(area) / 2 / (per * per);
          if (est < total * 0.75 || est > total * 1.3 || score < 0.04) return; // a thin trip rides one corridor twice
          cands.push({ pts, est, score });
        };
        for (let a = 0; a < anchors.length; a++)
          for (let b = a + 1; b < anchors.length; b++)
            for (let c = b + 1; c < anchors.length; c++) {
              consider([anchors[a], anchors[b], anchors[c]]);
              for (let d = c + 1; d < anchors.length; d++) consider([anchors[a], anchors[b], anchors[c], anchors[d]]);
            }
        // Which way round: the first leg heads east, or west, as asked.
        const firstLeg = (p: Anchor) => ((Math.atan2(p.x, p.y) * 180) / Math.PI + 360) % 360;
        const off = (deg: number, to: number) => Math.abs(((deg - to + 540) % 360) - 180);
        const ordered = (c: Cand): Anchor[] | null => {
          if (want === 'any') return c.pts;
          const to = want === 'east' ? 90 : 270;
          const rev = c.pts.slice().reverse();
          const pts = off(firstLeg(c.pts[0]), to) <= off(firstLeg(rev[0]), to) ? c.pts : rev;
          return off(firstLeg(pts[0]), to) <= 70 ? pts : null;
        };
        const usable = cands.filter((c) => ordered(c));
        const shared = (a: Cand, b: Cand) => a.pts.filter((p) => b.pts.includes(p)).length;
        const seeds: Cand[] = [];
        for (const c of usable.filter((c) => Math.abs(c.est - total) / total < 0.05).sort((a, b) => b.score - a.score)) {
          if (seeds.every((s) => shared(s, c) < 2)) seeds.push(c);
          if (seeds.length === 4) break;
        }
        const routeIt = async (c: Cand): Promise<Ride | null> => {
          const pts = ordered(c)!;
          const via = pts.map((p) => [p.lon, p.lat] as LonLat);
          const all: LonLat[] = [...(origin ? [body.start as LonLat] : []), base, ...via, base];
          const r = await routeVia(all, weights, gravel, undefined, all.slice(1)).catch(() => null);
          if (!r) return null;
          // every corner must really be on the route: a station the roads do
          // not reach (an island, over a border) would be a receipt nobody can get
          const along = measure(r.coords);
          if (via.some((v) => (snap(r.coords, along, v, 0, Infinity)?.offM ?? 1e9) > 400)) return null;
          // nor a corner at the end of a road: the ride would go down it and
          // straight back the same way (a border station, for one)
          if (via.some((v) => spurKm(r.coords, v) > 8)) return null;
          // a corner inside a town moves to the station at the town's edge, when the route passes one
          const onRoad = poisAlong(r.coords).filter((x) => x.kind === 'fuel');
          const moved = pts.map((p) => {
            if (!p.town) return p;
            const at = snap(r.coords, along, [p.lon, p.lat], 0, Infinity)?.alongKm ?? 0;
            const e = edgeOf({ kind: 'fuel', name: p.name, lon: p.lon, lat: p.lat, alongKm: at, offKm: 0, town: true }, onRoad);
            return e.lon === p.lon && e.lat === p.lat ? p : { ...p, lon: e.lon, lat: e.lat, name: e.name };
          });
          if (moved.some((p, n) => p !== pts[n])) {
            const via2 = moved.map((p) => [p.lon, p.lat] as LonLat);
            const all2: LonLat[] = [...(origin ? [body.start as LonLat] : []), base, ...via2, base];
            const r2 = await routeVia(all2, weights, gravel, undefined, all2.slice(1)).catch(() => null);
            if (r2 && r2.hours <= r.hours + 0.05)
              return { route: r2, turns: moved.map((p) => ({ name: TURN + (p.name || 'fuel station'), kind: 'fuel', lon: p.lon, lat: p.lat })), fills: via2, loop: true, first: firstLeg(pts[0]) };
          }
          return { route: r, turns: pts.map((p) => ({ name: TURN + (p.name || 'fuel station'), kind: 'fuel', lon: p.lon, lat: p.lat })), fills: via, loop: true, first: firstLeg(pts[0]) };
        };
        const fitLoop = async (seedCand: Cand): Promise<Ride | null> => {
          let cur = seedCand;
          let best: Ride | null = null;
          const tried = new Set<Cand>();
          for (let round = 0; round < 4; round++) {
            tried.add(cur);
            const ride = await routeIt(cur);
            if (!ride) {
              // unreachable corner: try the next best trip of the same length
              const now = cur;
              const other = usable.filter((x) => !tried.has(x) && Math.abs(x.est - now.est) / now.est < 0.025).sort((p, q) => q.score - p.score)[0];
              if (!other) break;
              cur = other;
              continue;
            }
            const counted = ride.route.km - fromKm;
            if (counted >= minKm && (!best || counted < best.route.km - fromKm)) best = ride;
            if (counted >= minKm && counted <= maxKm) break;
            // the straight-line guess was off by this much: look for the trip that makes up for it
            const wantEst = (cur.est * total) / counted;
            const now = cur;
            const next = usable
              .filter((x) => !tried.has(x) && Math.abs(x.est - wantEst) / wantEst < 0.025)
              .sort((p, q) => shared(q, now) - shared(p, now) || q.score - p.score)[0];
            if (!next) break;
            cur = next;
          }
          return best;
        };
        return (await Promise.all(seeds.map(fitLoop))).filter((r): r is Ride => !!r);
      };
      // The rider can ask for a shape: a loop that sets off east or west, the
      // ride north and back, or whatever is quickest.
      const shape = ['east', 'west', 'back'].includes(body.ironShape) ? (body.ironShape as string) : 'best';
      const tries: Promise<Ride | null>[] = [];
      if (outbound && (shape === 'best' || shape === 'back')) tries.push(fit(1, 60), fit(-1, 60), fit(1, 120), fit(-1, 120), fit(0, 0));
      const [fits, loops] = await Promise.all([Promise.all(tries), shape === 'back' ? [] : loopRides(shape === 'best' ? 'any' : (shape as 'east' | 'west'))]);
      const shapes = [...fits.filter((c): c is Ride => !!c), ...loops];
      if (!shapes.length) return { error: 'No ride of this length and shape found on the loaded map from here', status: 404 };
      // Coming back the same road is allowed but not wanted: 100 km of
      // repeated road weighs as much as an hour.
      const cost = (c: Ride) => c.route.hours + c.route.repeatedKm / 100;
      shapes.sort((a, b) => cost(a) - cost(b));
      // "Another" steps through the three best, but only through rides that
      // can fit the limit: the riding time plus 12 minutes a receipt stop and
      // a meal break every 7 hours. If none fits, the best one is shown with
      // its warning.
      const clock = (c: Ride) => c.route.hours + 0.2 * (c.turns.length + Math.floor(c.route.km / 480)) + Math.floor(c.route.hours / 7) / 3;
      const fitting = shapes.filter((c) => clock(c) <= iron.hours);
      const offer = fitting.length ? fitting : [shapes[0]];
      const pick = offer[Math.floor(seed / 2) % Math.min(3, offer.length)];
      if (origin) stops.push(origin);
      stops.push(...pick.turns);
      userFills.push(...pick.fills);
      route = pick.route;
    } else if (through.length) {
      const pts = through.map((s) => [s.lon, s.lat] as LonLat);
      if (round) {
        const hours = num(body.target?.hours, 0.5, 24);
        const km = num(body.target?.km, 20, 2000);
        const seed = Math.floor(num(body.seed, 0, 1e6) ?? 0);
        route = await routeLoopThrough(body.start, pts, hours != null ? { hours } : km != null ? { km } : null, weights, gravel, seed, shownLoops(body));
      } else {
        if (!isPoint(body?.end)) return { error: 'Set a destination', status: 400 };
        route = await routeVia([body.start, ...pts, body.end], weights, gravel, heading, pts);
      }
      if (!route) return { error: 'No route through these places on the loaded map', status: 404 };
      stops.push(...through);
    } else if (round) {
      const hours = num(body.target?.hours, 0.5, 24);
      const km = num(body.target?.km, 20, 2000);
      if (hours == null && km == null) return { error: 'Set a time or a distance', status: 400 };
      const seed = Math.floor(num(body.seed, 0, 1e6) ?? 0);
      route = await routeRoundTrip(body.start, hours != null ? { hours } : { km: km! }, weights, gravel, seed, shownLoops(body));
      if (!route) return { error: 'No loop found from here on the loaded map', status: 404 };
    } else {
      if (!isPoint(body?.end)) return { error: 'Set a destination', status: 400 };
      route = await routeAtoB(body.start, body.end, weights, gravel, heading);
      if (!route) return searchGaveUp() ? TOO_LONG : { error: 'No route between these points on the map', status: 404 };
    }
    // other loops the planner found, shown beside this one to pick from (round rides only)
    const { others: alts, ...main } = route as RouteResult & { others?: RouteResult[] };
    route = main;
    let planned = withStops(route, bike, userFills, stops);

    // Planned fuel stations that are off the line: send the route to the
    // pump, keeping its shape. Kept only if it does not blow the route up.
    const off = planned.fuel.stops.filter((f) => f.offKm > 0.05);
    // Not on an Iron Butt ride: the reshaped route could come out too short.
    if (off.length && isPoint(end) && !iron) {
      const pass = [
        ...planned.stops.map((s) => ({ point: [s.lon, s.lat] as LonLat, km: s.alongKm, offKm: 0 })),
        ...planned.fuel.stops
          .filter((f) => !planned.stops.some((s) => s.lon === f.lon && s.lat === f.lat))
          .map((f) => ({ point: [f.lon, f.lat] as LonLat, km: f.alongKm, offKm: f.offKm })),
      ];
      const detour = off.reduce((sum, f) => sum + 2 * f.offKm, 0);
      const r2 = await routeVia([body.start, ...viaThrough(route.coords, pass, MAX_VIA), end], weights, gravel, heading, pass.map((x) => x.point)).catch(() => null);
      if (r2 && r2.km <= route.km * 1.03 + detour + 2) {
        const fills: LonLat[] = [...userFills, ...planned.fuel.stops.map((f) => [f.lon, f.lat] as LonLat)];
        planned = withStops(r2, bike, fills, stops);
      }
    }
    if (iron) {
      const turns = planned.stops.filter((s) => s.name.startsWith(TURN)).map((s) => ({ ...s, name: s.name.slice(TURN.length) }));
      const origin = planned.stops.find((s) => s.name.startsWith(ORIGIN) || s.name.startsWith(START)) ?? null;
      planned.ironbutt = ironPlan(
        iron,
        planned,
        planned.fuel.stops,
        turns,
        origin && { ...origin, name: origin.name.replace(ORIGIN, '').replace(START, '') },
        ((f) => f && { ...f, name: f.name.replace(FINISH, '').replace(ORIGIN, '') })(ironOneWay ? (planned.stops.find((s) => s.name.startsWith(FINISH)) ?? null) : origin),
        planned.fuel.warning,
      );
    }
    if (alts?.length && !iron) planned.others = alts.map((o) => withStops(o, bike, userFills, stops));
    return { route: planned };
  } catch (e) {
    if ((e as Error)?.message === 'ROUTING_SLOW')
      return TOO_LONG;
    if ((e as Error)?.message === 'ROUTING_BUSY') return { error: 'Many riders are planning right now. Try again in a moment.', status: 429 };
    if ((e as Error)?.message === 'ROUTING_LEFT') return { error: 'The plan was stopped.', status: 499 };
    console.error('plan failed:', e); // anything else lands here: the server log tells which
    return { error: 'Routing engine is not running', status: 503 };
  }
}
