// Curve notes, like a rally co-driver's: the bends of the route line ahead,
// how tight each one is, and what that means at the road's speed limit.
// Worked out from the line alone (OpenStreetMap geometry), so a road drawn
// with too few points shows softer bends than it has: the grades lean to the
// cautious side for that reason.
import type { LonLat, Step } from './nav';

export type Bend = {
  fromKm: number;
  apexKm: number;
  toKm: number;
  dir: 'left' | 'right';
  radiusM: number; // the tightest part
  turnDeg: number; // how far the road turns in all
  shape: '' | 'tightens' | 'opens';
  safeKmh: number; // a comfortable lean at the tightest part
};
export type Grade = 'hairpin' | 'slow' | 'medium' | 'fast';

const STEP_M = 10; // the line is looked at every 10 m
const WINDOW = 4; // bendiness is measured over 40 m, so one stray map point is not a bend
const MIN_CURVE = 1 / 350; // a radius over 350 m is not a bend worth a note
const MIN_TURN = 20; // degrees
const LEAN = 3.0; // m/s² sideways: a relaxed touring lean, about 17 degrees

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

// The bends of a whole route. `along` is lib/nav's measure(coords) (km at each point).
// Turns at junctions and roundabouts are left out: the turn prompts call those.
export function findBends(coords: LonLat[], along: number[], steps: Step[] = []): Bend[] {
  const total = along[along.length - 1] ?? 0;
  if (coords.length < 3 || total < 0.1) return [];
  // the line every STEP_M metres, in metres east and north
  const n = Math.floor((total * 1000) / STEP_M) + 1;
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  let seg = 0;
  for (let i = 0; i < n; i++) {
    const km = (i * STEP_M) / 1000;
    while (seg < coords.length - 2 && along[seg + 1] < km) seg++;
    const a = coords[seg];
    const b = coords[seg + 1];
    const len = along[seg + 1] - along[seg];
    const t = len > 0 ? Math.min(1, Math.max(0, (km - along[seg]) / len)) : 0;
    const lon = a[0] + (b[0] - a[0]) * t;
    const lat = a[1] + (b[1] - a[1]) * t;
    // a flat projection is plenty for a few hundred metres at a time; the
    // scale follows the latitude so a long north-south ride stays true
    // measured from the first point: with the whole longitude, every step north
    // or south would also slide the point east or west as the scale changes
    xs[i] = (lon - coords[0][0]) * 111320 * Math.cos((lat * Math.PI) / 180);
    ys[i] = (lat - coords[0][1]) * 110570;
  }
  // heading of each 10 m piece, and the turn at each point (+ left, - right)
  const turn = new Float64Array(n);
  let prev = NaN;
  for (let i = 0; i < n - 1; i++) {
    const h = Math.atan2(ys[i + 1] - ys[i], xs[i + 1] - xs[i]);
    if (!Number.isNaN(prev) && (xs[i + 1] !== xs[i] || ys[i + 1] !== ys[i])) turn[i] = wrap(h - prev);
    prev = h;
  }
  const curve = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = i - WINDOW / 2; j < i + WINDOW / 2; j++) if (j >= 0 && j < n) sum += turn[j];
    curve[i] = sum / (WINDOW * STEP_M);
  }

  // Junction turns: where the route itself turns at a crossing or roundabout.
  const junctions = steps
    .filter((s) => Math.abs(s.sign) >= 2 || s.sign === 6 || s.sign === -6)
    .map((s) => ({ km: along[Math.min(s.at, along.length - 1)] ?? 0, reach: s.sign === 6 || s.sign === -6 ? 0.08 : 0.04 }));

  const bends: Bend[] = [];
  let i = 0;
  while (i < n) {
    if (Math.abs(curve[i]) <= MIN_CURVE) {
      i++;
      continue;
    }
    const sign = Math.sign(curve[i]);
    let j = i;
    // one bend while the road keeps turning the same way; a 20 m straight inside it does not end it
    const goesOn = (k: number, min: number) => k < n && Math.sign(curve[k]) === sign && Math.abs(curve[k]) > min;
    while (j + 1 < n && (goesOn(j + 1, MIN_CURVE * 0.5) || goesOn(j + 3, MIN_CURVE))) j++;
    let turned = 0;
    let peak = 0;
    let peakAt = i;
    for (let k = i; k <= j; k++) {
      turned += turn[k];
      if (Math.abs(curve[k]) > peak) {
        peak = Math.abs(curve[k]);
        peakAt = k;
      }
    }
    const turnDeg = (Math.abs(turned) * 180) / Math.PI;
    const apexKm = (peakAt * STEP_M) / 1000;
    if (turnDeg >= MIN_TURN && !junctions.some((x) => Math.abs(x.km - apexKm) <= x.reach)) {
      const radiusM = Math.max(5, 1 / peak);
      let shape: Bend['shape'] = '';
      if (j - i >= 6) {
        const mid = Math.floor((i + j) / 2);
        let first = 0;
        let second = 0;
        for (let k = i; k <= j; k++) {
          if (k <= mid) first = Math.max(first, Math.abs(curve[k]));
          else second = Math.max(second, Math.abs(curve[k]));
        }
        if (second > first * 1.5) shape = 'tightens';
        else if (first > second * 1.5) shape = 'opens';
      }
      bends.push({
        fromKm: (i * STEP_M) / 1000,
        apexKm,
        toKm: (j * STEP_M) / 1000,
        dir: sign > 0 ? 'left' : 'right',
        radiusM: Math.round(radiusM),
        turnDeg: Math.round(turnDeg),
        shape,
        safeKmh: Math.round(Math.min(200, Math.sqrt(LEAN * radiusM) * 3.6)),
      });
    }
    i = j + 1;
  }
  return bends;
}

// How a bend rides at the road's limit, or at the rider's speed where the
// map has no limit. Null: gentle enough to need no note.
export function gradeOf(b: Bend, limitKmh: number | null, speedKmh: number): Grade | null {
  const ref = limitKmh ?? (speedKmh >= 30 ? speedKmh : 80);
  if (b.turnDeg >= 120 && b.safeKmh <= 40) return 'hairpin';
  const ratio = b.safeKmh / ref;
  if (ratio >= 1.15) return null;
  if (ratio >= 0.85) return 'fast';
  if (ratio >= 0.6) return 'medium';
  return 'slow';
}

// The speed limit at a point of the route, from [from km, to km, km/h] stretches.
export function limitAt(limits: [number, number, number][] | undefined, km: number): number | null {
  if (!limits?.length) return null;
  let lo = 0;
  let hi = limits.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [a, b, v] = limits[mid];
    if (km < a) hi = mid - 1;
    else if (km > b) lo = mid + 1;
    else return v;
  }
  return null;
}

// What is said for a bend: "Slow left, tightens", "Hairpin right".
export function bendWords(grade: Grade, b: Bend): string {
  const g = grade === 'hairpin' ? 'Hairpin' : grade[0].toUpperCase() + grade.slice(1);
  return `${g} ${b.dir}${b.shape ? `, ${b.shape}` : ''}`;
}
