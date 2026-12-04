// How far a tank goes depends on speed. A bike can give a second, shorter
// range for fast riding (about 140 km/h); these work out the range in between.

const between = (slow: number, fast: number, v: number) => Math.min(1, Math.max(0, (v - slow) / (fast - slow)));

// Range to plan fuel with, from the route's average speed. A route that
// averages 95 km/h at legal speeds is all motorway, where the fast range applies; at 70 and
// under it is back roads and the normal range holds.
export function planningRange(rangeKm: number, fastRangeKm: number | null | undefined, avgKmh: number): number {
  if (!fastRangeKm || fastRangeKm >= rangeKm || !Number.isFinite(avgKmh)) return rangeKm;
  return rangeKm + (fastRangeKm - rangeKm) * between(70, 95, avgKmh);
}

// While riding: how much tank a kilometre takes at this speed, 1 at 100 km/h
// and under, rising to range / fast range at 140.
export function thirst(rangeKm: number, fastRangeKm: number | null | undefined, kmh: number): number {
  if (!fastRangeKm || fastRangeKm >= rangeKm) return 1;
  return rangeKm / (rangeKm + (fastRangeKm - rangeKm) * between(100, 140, kmh));
}
