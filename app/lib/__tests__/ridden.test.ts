import { describe, expect, it } from 'vitest';
import { riddenRoads } from '../ridden';

// A line of recorded points (lon, lat, s, kmh, ele) from `from` going `dLon`/`dLat` per point.
const line = (from: [number, number], dLon: number, dLat: number, n: number) => {
  const pts: number[] = [];
  for (let i = 0; i < n; i++) pts.push(from[0] + dLon * i, from[1] + dLat * i, i * 5, 80, -1000);
  return pts;
};
const KM_LON = 1 / (111320 * Math.cos((59.4 * Math.PI) / 180)); // degrees of lon per metre at 59.4 N
const M_LAT = 1 / 110570;

describe('ridden roads', () => {
  const a = line([24.7, 59.4], 100 * KM_LON, 0, 51); // 5 km east
  // the same road with 8 m of GPS offset, then 3 km further
  const b = line([24.7, 59.4 + 8 * M_LAT], 100 * KM_LON, 0, 81);
  // out and back on a new road north of the start: 2 km up, 2 km down
  const up = line([24.6, 59.45], 0, 100 * M_LAT, 21);
  const c = [...up];
  for (let i = 19; i >= 0; i--) c.push(up[i * 5], up[i * 5 + 1], 200 + (20 - i) * 5, 80, -1000);

  const r = riddenRoads([
    { id: 'b', startedAt: '2026-06-02T10:00:00Z', pts: b },
    { id: 'a', startedAt: '2026-06-01T10:00:00Z', pts: a },
    { id: 'c', startedAt: '2026-06-03T10:00:00Z', pts: c },
  ]);

  it('counts the first ride as all new road', () => {
    expect(r.newKm.a).toBeGreaterThan(4.9);
    expect(r.newKm.a).toBeLessThan(5.1);
  });
  it('sees the same road through GPS offset: only the extra 3 km is new', () => {
    expect(r.newKm.b).toBeGreaterThan(2.8);
    expect(r.newKm.b).toBeLessThan(3.2);
  });
  it('does not count the way back of an out-and-back as new', () => {
    expect(r.newKm.c).toBeGreaterThan(1.9);
    expect(r.newKm.c).toBeLessThan(2.2);
  });
  it('totals', () => {
    expect(r.rides).toBe(3);
    expect(r.km).toBeGreaterThan(15.9);
    expect(r.uniqueKm).toBeGreaterThan(9.8);
    expect(r.uniqueKm).toBeLessThan(10.3);
    expect(r.maxN).toBe(2);
  });
  it('draws the shared road once, marked as ridden twice, and the rest once', () => {
    const twice = r.features.filter((f) => f.properties.n === 2);
    const once = r.features.filter((f) => f.properties.n === 1);
    expect(twice.length).toBeGreaterThan(0);
    expect(once.length).toBeGreaterThan(0);
    // the shared road is drawn only by the first ride: nothing drawn twice west of 5 km
    const lenKm = (fs: typeof twice) =>
      fs.reduce((sum, f) => {
        const c = f.geometry.coordinates;
        let m = 0;
        for (let i = 1; i < c.length; i++) m += Math.hypot((c[i][0] - c[i - 1][0]) / KM_LON, (c[i][1] - c[i - 1][1]) / M_LAT);
        return sum + m / 1000;
      }, 0);
    expect(lenKm(twice)).toBeGreaterThan(4.8);
    expect(lenKm(twice)).toBeLessThan(5.2);
    expect(lenKm(once)).toBeGreaterThan(4.8); // 3 km of ride b + about 2 km of ride c
    expect(lenKm(once)).toBeLessThan(5.4);
  });
  it('keeps the drawn lines small: no 10 m samples on straights', () => {
    const points = r.features.reduce((s, f) => s + f.geometry.coordinates.length, 0);
    expect(points).toBeLessThan(220);
  });
});
