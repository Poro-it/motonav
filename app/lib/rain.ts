// Rain on a planned ride (browser side): which points of the route to ask the
// weather for, and what to tell the rider about the answer. The forecast
// itself comes from /api/weather (lib/weather.ts).
import { measure, pointAt, type LonLat } from './nav';

export const WET_MM = 0.2; // mm per hour from which a stretch counts as rain
const STEP_KM = 25;
const MAX_STEPS = 47; // one less than the server takes points
const GUST_MS = 15;
const COLD_C = 3;

export type Samples = { km: number[]; stepKm: number; points: [number, number, number][] };
export type Forecast = {
  rain: (number | null)[][];
  wind: (number | null)[];
  gust: (number | null)[];
  temp: (number | null)[];
  prob: (number | null)[];
  past7?: (number | null)[]; // mm of rain in the last seven days at each point
  pastPending?: boolean; // that answer is still on its way
};
export type Stretch = { fromKm: number; toKm: number; mm: number; atMin: number };
export type RainView = {
  known: boolean; // false: the ride lies beyond the forecast
  stretches: Stretch[];
  wetKm: number;
  later: { hours: number; wetKm: number } | null; // a later start that is clearly drier
  gust: { ms: number; km: number } | null;
  cold: { c: number; km: number } | null;
};

// A point every 25 km (further apart on a very long ride), with the minutes
// into the ride at which the rider is there.
export function samples(coords: LonLat[], km: number, hours: number): Samples {
  const along = measure(coords);
  const total = along[along.length - 1] || km;
  const steps = Math.min(MAX_STEPS, Math.max(1, Math.ceil(total / STEP_KM)));
  const stepKm = total / steps;
  const out: Samples = { km: [], stepKm, points: [] };
  for (let i = 0; i <= steps; i++) {
    const at = i * stepKm;
    const p = pointAt(coords, along, at).point;
    out.km.push(at);
    out.points.push([+p[0].toFixed(3), +p[1].toFixed(3), Math.round((at / total) * hours * 60)]);
  }
  return out;
}

const wetKmOf = (row: (number | null)[], stepKm: number) => row.filter((mm) => mm != null && mm >= WET_MM).length * stepKm;

export function rainView(s: Samples, f: Forecast): RainView {
  const now = f.rain[0] ?? [];
  const last = s.km[s.km.length - 1];
  const stretches: Stretch[] = [];
  now.forEach((mm, i) => {
    if (mm == null || mm < WET_MM) return;
    const fromKm = Math.max(0, s.km[i] - s.stepKm / 2);
    const toKm = Math.min(last, s.km[i] + s.stepKm / 2);
    const prev = stretches[stretches.length - 1];
    if (prev && fromKm - prev.toKm < 0.01) {
      prev.toKm = toKm;
      prev.mm = Math.max(prev.mm, mm);
    } else stretches.push({ fromKm, toKm, mm, atMin: s.points[i][2] });
  });
  const wetKm = wetKmOf(now, s.stepKm);
  let later: RainView['later'] = null;
  if (wetKm > 0) {
    for (let h = 1; h < f.rain.length; h++) {
      // only a start whose whole ride is inside the forecast counts
      if (f.rain[h].some((mm) => mm == null)) continue;
      const w = wetKmOf(f.rain[h], s.stepKm);
      if (w <= wetKm / 2 && (!later || w < later.wetKm)) later = { hours: h, wetKm: w };
      if (later?.wetKm === 0) break;
    }
  }
  const worst = (list: (number | null)[], pick: (a: number, b: number) => boolean) => {
    let at = -1;
    list.forEach((v, i) => {
      if (v != null && (at < 0 || pick(v, list[at] as number))) at = i;
    });
    return at;
  };
  const g = worst(f.gust.some((v) => v != null) ? f.gust : f.wind, (a, b) => a > b);
  const gusts = f.gust.some((v) => v != null) ? f.gust : f.wind;
  const c = worst(f.temp, (a, b) => a < b);
  return {
    known: now.some((mm) => mm != null),
    stretches,
    wetKm,
    later,
    gust: g >= 0 && (gusts[g] as number) >= GUST_MS ? { ms: gusts[g] as number, km: s.km[g] } : null,
    cold: c >= 0 && (f.temp[c] as number) <= COLD_C ? { c: f.temp[c] as number, km: s.km[c] } : null,
  };
}

export const rainWord = (mm: number) => (mm < 0.5 ? 'Light rain' : mm < 2 ? 'Rain' : 'Heavy rain');

// While riding: a point every 10 km of the next 150 km of the route, with the
// minutes until the rider is there at `kmh`.
const AHEAD_KM = 150;
const AHEAD_STEP = 10;
export function samplesAhead(coords: LonLat[], fromKm: number, kmh: number): Samples {
  const along = measure(coords);
  const total = along[along.length - 1];
  const out: Samples = { km: [], stepKm: AHEAD_STEP, points: [] };
  for (let at = fromKm; at <= Math.min(total, fromKm + AHEAD_KM); at += AHEAD_STEP) {
    const p = pointAt(coords, along, at).point;
    out.km.push(at);
    out.points.push([+p[0].toFixed(3), +p[1].toFixed(3), Math.round(((at - fromKm) / Math.max(20, kmh)) * 60)]);
  }
  return out;
}

// The first rain ahead, or null: how far, in how many minutes, how hard.
// A touch above the planning threshold: a spoken warning should mean it.
export function rainAhead(s: Samples, f: Forecast, fromKm: number): { km: number; min: number; mm: number } | null {
  const row = f.rain[0] ?? [];
  const i = row.findIndex((mm) => mm != null && mm >= 0.3);
  return i < 0 ? null : { km: Math.max(0, s.km[i] - fromKm - s.stepKm / 2), min: s.points[i][2], mm: row[i] as number };
}

// Unpaved stretches where a lot of rain fell in the last seven days: the
// ground may be soft. Each stretch takes the rain of the sample point nearest
// to its middle. From 30 mm "may be soft", from 60 mm "likely muddy": first
// guesses, to be tuned by riding. `frozen`: it is at or below zero there now,
// so it is ice or snow, not mud.
export const SOFT_MM = 30;
export const MUD_MM = 60;
export type Soft = { km: number; fromKm: number; toKm: number; mm: number; frozen: boolean };
export function softGround(s: Samples, f: Forecast, unpaved: [number, number][] | undefined): Soft | null {
  if (!f.past7 || !unpaved?.length) return null;
  let out: Soft | null = null;
  for (const [a, b] of unpaved) {
    const mid = (a + b) / 2;
    let i = 0;
    for (let n = 1; n < s.km.length; n++) if (Math.abs(s.km[n] - mid) < Math.abs(s.km[i] - mid)) i = n;
    const mm = f.past7[i];
    if (mm == null || mm < SOFT_MM) continue;
    const cold = f.temp[i] != null && (f.temp[i] as number) <= 0;
    if (!out) out = { km: b - a, fromKm: a, toKm: b, mm, frozen: cold };
    else {
      out.km += b - a;
      out.toKm = b;
      out.mm = Math.max(out.mm, mm);
      out.frozen = out.frozen && cold;
    }
  }
  return out;
}
