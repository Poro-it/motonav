// Navigation maths: where the rider is on the route, what the next turn is,
// and what to say. No map and no browser calls, so it can be tested alone.
import { spread, spreadIndex } from './gpx';
import type { Step } from './routing';

export type { Step };
export type LonLat = [number, number];

const R = Math.PI / 180;
// Flat-earth metres around a reference latitude: exact enough within a few km.
const toXY = (p: LonLat, lat0: number): [number, number] => [p[0] * Math.cos(lat0 * R) * 111320, p[1] * 110570];

export function metres(a: LonLat, b: LonLat) {
  const [ax, ay] = toXY(a, a[1]);
  const [bx, by] = toXY(b, a[1]);
  return Math.hypot(bx - ax, by - ay);
}

export function bearing(a: LonLat, b: LonLat) {
  const [ax, ay] = toXY(a, a[1]);
  const [bx, by] = toXY(b, a[1]);
  return ((Math.atan2(bx - ax, by - ay) / R) + 360) % 360;
}

// Distance from the start to every point of the line, in km.
export function measure(coords: LonLat[]): number[] {
  const along = [0];
  for (let i = 1; i < coords.length; i++) along.push(along[i - 1] + metres(coords[i - 1], coords[i]) / 1000);
  return along;
}

export type Snap = { index: number; alongKm: number; offM: number; point: LonLat; bearing: number };

// The nearest spot on the route between `fromKm` and `toKm` along it.
export function snap(coords: LonLat[], along: number[], p: LonLat, fromKm: number, toKm: number): Snap | null {
  let best: Snap | null = null;
  // first segment that ends after fromKm
  let lo = 0;
  let hi = coords.length - 2;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (along[mid + 1] < fromKm) lo = mid + 1;
    else hi = mid;
  }
  const [px, py] = toXY(p, p[1]);
  for (let i = lo; i < coords.length - 1 && along[i] <= toKm; i++) {
    const [ax, ay] = toXY(coords[i], p[1]);
    const [bx, by] = toXY(coords[i + 1], p[1]);
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    const off = Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
    if (!best || off < best.offM) {
      best = {
        index: i,
        alongKm: along[i] + (along[i + 1] - along[i]) * t,
        offM: off,
        point: [coords[i][0] + (coords[i + 1][0] - coords[i][0]) * t, coords[i][1] + (coords[i + 1][1] - coords[i][1]) * t],
        bearing: len2 ? bearing(coords[i], coords[i + 1]) : 0,
      };
    }
  }
  return best;
}

// The point a given distance along the route, for the simulated ride.
export function pointAt(coords: LonLat[], along: number[], km: number): { point: LonLat; bearing: number } {
  const last = coords.length - 1;
  if (km <= 0) return { point: coords[0], bearing: bearing(coords[0], coords[Math.min(1, last)]) };
  if (km >= along[last]) return { point: coords[last], bearing: bearing(coords[Math.max(0, last - 1)], coords[last]) };
  let lo = 0;
  let hi = last - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (along[mid + 1] < km) lo = mid + 1;
    else hi = mid;
  }
  const span = along[lo + 1] - along[lo];
  const t = span ? (km - along[lo]) / span : 0;
  const a = coords[lo];
  const b = coords[lo + 1];
  return { point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], bearing: bearing(a, b) };
}

// The next turn at or after `alongKm`, and how far it is.
export function nextStep(steps: Step[], along: number[], alongKm: number): { step: Step; n: number; distM: number } | null {
  for (let n = 0; n < steps.length; n++) {
    const s = steps[n];
    if (s.sign === 0) continue; // setting off is not a turn
    const d = (along[Math.min(s.at, along.length - 1)] - alongKm) * 1000;
    if (d > -15) return { step: s, n, distM: Math.max(0, d) };
  }
  return null;
}

const MOVE: Record<number, string> = {
  [-98]: 'Make a U-turn',
  [-8]: 'Make a U-turn',
  8: 'Make a U-turn',
  [-7]: 'Keep left',
  7: 'Keep right',
  [-3]: 'Sharp left',
  [-2]: 'Turn left',
  [-1]: 'Bear left',
  1: 'Bear right',
  2: 'Turn right',
  3: 'Sharp right',
  4: 'Arrive',
  9: 'Take the ferry',
};

// Short line for the banner: "Turn left", "Roundabout, exit 2".
export function stepTitle(s: Step) {
  if (s.sign === 6) return s.exit ? `Roundabout, exit ${s.exit}` : 'Roundabout';
  return MOVE[s.sign] ?? 'Continue';
}

// Road the turn leads onto: "1835 Kokkilantie".
export function stepRoad(s: Step) {
  return [s.ref, s.name].filter(Boolean).join(' ');
}

const ORDINAL = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh'];

// The spoken line. Only road numbers are spoken: a number is on the signs
// and a synthetic voice reads it right, while an English voice mangles
// Finnish and Estonian street names. The banner shows the name.
export function stepSpeech(s: Step, distM: number | null) {
  let move: string;
  if (s.sign === 6) move = s.exit ? `at the roundabout, take the ${ORDINAL[s.exit] ?? `${s.exit}th`} exit` : 'enter the roundabout';
  else if (s.sign === 4) move = 'you arrive';
  else move = (MOVE[s.sign] ?? 'Continue').toLowerCase();
  const onto = s.sign === 4 || s.sign === 9 ? '' : s.ref ? ` onto road ${s.ref.split(';')[0]}` : '';
  const text = distM == null ? `${move}${onto}` : `In ${spokenDistance(distM)}, ${move}${onto}`;
  return text[0].toUpperCase() + text.slice(1);
}

export function spokenDistance(m: number) {
  if (m >= 950) {
    const km = Math.round(m / 100) / 10;
    return km === 1 ? '1 kilometre' : `${km >= 10 ? Math.round(km) : km} kilometres`;
  }
  return `${Math.max(50, Math.round(m / 50) * 50)} metres`;
}

export function shownDistance(m: number) {
  if (m >= 10000) return `${Math.round(m / 1000)} km`;
  if (m >= 1000) return `${(m / 1000).toFixed(1)} km`;
  if (m >= 100) return `${Math.round(m / 50) * 50} m`;
  return `${Math.max(10, Math.round(m / 10) * 10)} m`;
}

// Which spoken prompts are due for a turn `distM` ahead at this speed.
// Returns the stage reached: 1 early warning, 2 get ready, 3 turn now.
export function promptStage(distM: number, speedMs: number) {
  const now = Math.max(40, speedMs * 4); // four seconds before the turn
  if (distM <= now) return 3;
  if (distM <= Math.max(300, speedMs * 14)) return 2;
  if (distM <= 1200 && distM >= 800) return 1;
  return 0;
}

// Where the rider, now off the route, should come back to it: the nearest
// spot ahead, with skipped road counted against it (a quarter of its length),
// so a return leg passing close by does not cut the loop short.
export function rejoinKm(coords: LonLat[], along: number[], p: LonLat, fromKm: number): number {
  const total = along[along.length - 1];
  let best = fromKm;
  let bestCost = Infinity;
  for (let k = fromKm; k < total; k += 1) {
    const hit = snap(coords, along, p, k, k + 1);
    if (!hit) continue;
    const cost = hit.offM + (hit.alongKm - fromKm) * 250;
    if (cost < bestCost) {
      bestCost = cost;
      best = hit.alongKm;
    }
  }
  return best;
}

// Points to ride through on the way back onto the planned route: spots on
// straight stretches of what is left of the line after `fromKm`, about one
// per 12 km, the end excluded.
export function rejoinPoints(coords: LonLat[], along: number[], fromKm: number, maxCount: number): LonLat[] {
  const total = along[along.length - 1];
  const left = total - fromKm;
  if (left < 2) return [];
  let i = 0;
  while (i < coords.length - 1 && along[i] < fromKm) i++;
  const count = Math.min(maxCount, Math.max(1, Math.round(left / 12)));
  const rest = coords.slice(i);
  if (rest.length <= count + 2) return rest.slice(1, -1).slice(0, maxCount);
  return spread(rest, count + 2).slice(1, -1);
}

// Points to route through so the result keeps the shape of `coords` and
// passes the given stops: about a dozen spots on the line, with each stop
// put in at its place along it. A shaping point close to a stop is left out,
// so the way to the stop and back is the router's choice.
export function viaThrough(coords: LonLat[], stops: { point: LonLat; km: number; offKm: number }[], max: number): LonLat[] {
  const along = measure(coords);
  const room = Math.max(2, Math.min(14, max - stops.length));
  const shape = spreadIndex(coords, room + 2)
    .slice(1, -1)
    .map((k) => ({ point: coords[k], km: along[k], stop: false }))
    .filter((p) => !stops.some((s) => Math.abs(s.km - p.km) < Math.max(1.5, s.offKm * 3)));
  return [...shape, ...stops.map((s) => ({ point: s.point, km: s.km, stop: true }))]
    .sort((a, b) => a.km - b.km)
    .slice(0, max)
    .map((p) => p.point);
}
