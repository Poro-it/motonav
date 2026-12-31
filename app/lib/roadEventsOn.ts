// Which road events lie on a route, and where along it. Plain arithmetic with
// no server parts, so the planner (lib/plan.ts) and the ride on the phone
// (components/useRide.ts) use the same rule.
import type { LonLat } from './nav';

// `jam`: a queue or slow traffic, in one direction of the road
export type EventKind = 'works' | 'closed' | 'accident' | 'hazard' | 'jam';
export type RoadEventLike = { id: string; country: string; kind: EventKind; title: string; detail: string; from: string | null; to: string | null; point: LonLat; line?: LonLat[]; blocks?: true };
// An event as the route carries it: where it is, and how far along.
export type RouteEvent = { id: string; country: string; kind: EventKind; title: string; detail: string; from: string | null; to: string | null; lon: number; lat: number; alongKm: number; blocks?: true };

const ON_ROAD_M = 25; // a point this close to the line is on the road being ridden
const CELL = 0.01; // degrees: the grid the route's pieces are sorted into

const mPerLat = 110570;
const mPerLon = (lat: number) => 111320 * Math.cos((lat * Math.PI) / 180);

// Distance in metres from p to the piece a-b, and how far along the piece (0..1) the nearest spot is.
function toPiece(p: LonLat, a: LonLat, b: LonLat): { m: number; t: number } {
  const kx = mPerLon(p[1]);
  const ax = (a[0] - p[0]) * kx;
  const ay = (a[1] - p[1]) * mPerLat;
  const bx = (b[0] - p[0]) * kx;
  const by = (b[1] - p[1]) * mPerLat;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  return { m: Math.hypot(ax + t * dx, ay + t * dy), t };
}

// The route, ready to be asked "is this point on you, and where".
export function routeIndex(coords: LonLat[]) {
  const km: number[] = [0];
  const cells = new Map<string, number[]>();
  const put = (x: number, y: number, n: number) => {
    const key = `${Math.floor(x / CELL)}:${Math.floor(y / CELL)}`;
    const list = cells.get(key);
    if (!list) cells.set(key, [n]);
    else if (list[list.length - 1] !== n) list.push(n);
  };
  for (let n = 0; n + 1 < coords.length; n++) {
    const a = coords[n];
    const b = coords[n + 1];
    const len = Math.hypot((b[0] - a[0]) * mPerLon(a[1]), (b[1] - a[1]) * mPerLat);
    km.push(km[n] + len / 1000);
    // a long straight piece crosses several cells: it is entered in each
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / (CELL / 2)));
    for (let s = 0; s <= steps; s++) put(a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps, n);
  }
  // Nearest spot of the route to p within `reach` metres: its distance and its km along, or null.
  const near = (p: LonLat, reach = ON_ROAD_M): { m: number; km: number } | null => {
    let best: { m: number; km: number } | null = null;
    const cx = Math.floor(p[0] / CELL);
    const cy = Math.floor(p[1] / CELL);
    for (let ix = cx - 1; ix <= cx + 1; ix++)
      for (let iy = cy - 1; iy <= cy + 1; iy++)
        for (const n of cells.get(`${ix}:${iy}`) ?? []) {
          const d = toPiece(p, coords[n], coords[n + 1]);
          if (d.m <= reach && (!best || d.m < best.m)) best = { m: d.m, km: km[n] + (km[n + 1] - km[n]) * d.t };
        }
    return best;
  };
  return { near, totalKm: km[km.length - 1] };
}

// The events that are on this route, in riding order. An event with a line (a stretch of works)
// counts when at least two of its points are on the route; one with only a point when that point is. Works on the road beside, or on a bridge over, are mostly left out by the 25 m.
export function eventsOnRoute(coords: LonLat[], events: RoadEventLike[]): RouteEvent[] {
  if (coords.length < 2 || !events.length) return [];
  const idx = routeIndex(coords);
  const out: RouteEvent[] = [];
  for (const e of events) {
    let hit = idx.near(e.point);
    if (e.line && e.line.length > 1) {
      const step = Math.max(1, Math.floor(e.line.length / 12));
      const hits = [];
      for (let n = 0; n < e.line.length; n += step) {
        const h = idx.near(e.line[n]);
        if (h) hits.push(h);
      }
      // a road that only crosses the stretch touches it at one spot: that is not riding along it
      if (hits.length < (e.line.length > 2 ? 2 : 1)) continue;
      // a queue is in one direction: its line runs the way the traffic does, and a rider coming the other way is not in it
      if (e.kind === 'jam' && hits.length > 1 && hits[0].km > hits[hits.length - 1].km + 0.2) continue;
      if (e.line.length > 2) {
        // riding along it covers most of its length; crossing it covers only the width of the road
        let lenKm = 0;
        for (let n = 1; n < e.line.length; n++) lenKm += Math.hypot((e.line[n][0] - e.line[n - 1][0]) * mPerLon(e.line[n][1]), (e.line[n][1] - e.line[n - 1][1]) * mPerLat) / 1000;
        const kms = hits.map((h) => h.km);
        if (Math.max(...kms) - Math.min(...kms) < Math.min(lenKm * 0.6, 2)) continue;
      }
      hit = null;
      // where the rider meets it first
      for (const h of hits) if (!hit || h.km < hit.km) hit = h;
    }
    if (!hit) continue;
    out.push({ id: e.id, country: e.country, kind: e.kind, title: e.title, detail: e.detail, from: e.from, to: e.to, lon: e.point[0], lat: e.point[1], alongKm: Math.round(hit.km * 100) / 100, ...(e.blocks ? { blocks: true as const } : {}) });
  }
  return out.sort((a, b) => a.alongKm - b.alongKm);
}

// The piece of ground a closed road takes up, as a ring the routing engine is told to stay out of:
// a strip 12 m either side of the closed stretch, or a small square round a single point.
export function closedGround(e: RoadEventLike): LonLat[] {
  const half = 12;
  const line = e.line && e.line.length > 1 ? e.line : null;
  if (!line) {
    const dx = 15 / mPerLon(e.point[1]);
    const dy = 15 / mPerLat;
    const [x, y] = e.point;
    return [[x - dx, y - dy], [x + dx, y - dy], [x + dx, y + dy], [x - dx, y + dy], [x - dx, y - dy]];
  }
  const left: LonLat[] = [];
  const right: LonLat[] = [];
  for (let n = 0; n < line.length; n++) {
    const a = line[Math.max(0, n - 1)];
    const b = line[Math.min(line.length - 1, n + 1)];
    const kx = mPerLon(line[n][1]);
    const ux = (b[0] - a[0]) * kx;
    const uy = (b[1] - a[1]) * mPerLat;
    const len = Math.hypot(ux, uy) || 1;
    // the direction across the road, in degrees
    const ox = ((-uy / len) * half) / kx;
    const oy = ((ux / len) * half) / mPerLat;
    left.push([line[n][0] + ox, line[n][1] + oy]);
    right.push([line[n][0] - ox, line[n][1] - oy]);
  }
  return [...left, ...right.reverse(), left[0]];
}

// box [west, south, east, north] round a line, with a little room
export function boxOf(coords: LonLat[], pad = 0.01): [number, number, number, number] {
  let w = 180;
  let s = 90;
  let e = -180;
  let n = -90;
  for (const [x, y] of coords) {
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < s) s = y;
    if (y > n) n = y;
  }
  return [w - pad, s - pad, e + pad, n + pad];
}
