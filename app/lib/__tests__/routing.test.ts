import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { avoidGround, bypassTowns, closedText, mapsOpenText, modelFor, sameShare, seenIndex, shunRoads, spurKm, withMapAccess, type LonLat, type RouteResult } from '../routing';
import type { Weights } from '../model';

const fast: Weights = { fast: 1000, curvy: 0, scenery: 0, sights: 0 };
const ll = (x: number, y: number): LonLat => [24 + x / 57300, 59 + y / 110570]; // metres east / north
const line = (from: [number, number], to: [number, number], stepM = 20): LonLat[] => {
  const n = Math.max(1, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / stepM));
  return Array.from({ length: n + 1 }, (_, i) => ll(from[0] + ((to[0] - from[0]) * i) / n, from[1] + ((to[1] - from[1]) * i) / n));
};
const asRoute = (coords: LonLat[]) => ({ coords }) as RouteResult;

describe('modelFor', () => {
  beforeEach(() => {
    // the engine is never asked: "is the map scored?" just fails
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in tests'); }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('closes the countries a public rider may not use', async () => {
    const m = await withMapAccess('public', () => modelFor([24, 59], fast, false));
    const closed = m.priority.find((r) => r.if?.includes('country == '));
    expect(closed?.multiply_by).toBe('0');
    expect(closed?.if).toContain('country == SWE');
    expect(closed?.if).not.toContain('country == EST');
  });

  it('closes nothing for an admin', async () => {
    const m = await withMapAccess('admin', () => modelFor([24, 59], fast, false));
    expect(m.priority.some((r) => r.if?.includes('country == '))).toBe(false);
  });

  it('adds the roads the rider would rather not ride, at a tenth', async () => {
    const m = await withMapAccess('admin', async () => {
      shunRoads({ toll: true, motorways: true });
      return modelFor([24, 59], fast, false);
    });
    expect(m.priority).toContainEqual({ if: 'toll == ALL', multiply_by: '0.1' });
    expect(m.priority).toContainEqual({ if: 'road_class == MOTORWAY', multiply_by: '0.1' });
    expect(m.priority.some((r) => r.if === 'road_environment == FERRY')).toBe(false);
  });

  it('goes round towns and takes no ferries when asked to bypass towns', async () => {
    const m = await withMapAccess('admin', async () => {
      bypassTowns();
      return modelFor([24, 59], fast, false);
    });
    expect(m.priority).toContainEqual({ if: 'road_environment == FERRY', multiply_by: '0' });
    expect(m.priority.some((r) => r.if?.startsWith('urban_density == CITY'))).toBe(true);
  });

  it('keeps out of closed ground', async () => {
    const ring: [number, number][] = [[24, 59], [24.1, 59], [24.1, 59.1], [24, 59]];
    const m = await withMapAccess('admin', async () => {
      avoidGround([ring, ring]);
      return modelFor([24, 59], fast, false);
    });
    expect(m.priority).toContainEqual({ if: 'in_shut0 || in_shut1', multiply_by: '0' });
    const areas = (m as unknown as { areas: { features: { id: string; geometry: { coordinates: unknown } }[] } }).areas;
    expect(areas.features.map((f) => f.id)).toEqual(['shut0', 'shut1']);
    expect(areas.features[0].geometry.coordinates).toEqual([ring]);
  });

  it('does not carry one plan\'s choices into the next', async () => {
    await withMapAccess('admin', async () => shunRoads({ toll: true }));
    const m = await withMapAccess('admin', () => modelFor([24, 59], fast, false));
    expect(m.priority.some((r) => r.if === 'toll == ALL')).toBe(false);
  });
});

describe('open and closed country text', () => {
  it('names the open countries and the closed ones', () => {
    expect(mapsOpenText()).toBe('Estonia, Latvia, Lithuania and Finland');
    expect(closedText()).toMatch(/^Sweden, Norway, .*France, Spain, Portugal, Italy, .*Bosnia and Herzegovina, .*North Macedonia, .*Ukraine or Turkey$/);
    expect(closedText()).toContain('Czech republic');
  });
});

describe('sameShare', () => {
  const loop = line([0, 0], [3000, 0]);

  it('is 0 with nothing seen before', () => {
    expect(seenIndex([])).toBeNull();
    expect(sameShare(asRoute(loop), null)).toBe(0);
  });

  it('is about 1 for the same line, and 0 for one 1 km away', () => {
    const seen = seenIndex([loop]);
    expect(sameShare(asRoute(line([0, 0], [3000, 0])), seen)).toBeGreaterThan(0.95);
    expect(sameShare(asRoute(line([0, 1000], [3000, 1000])), seen)).toBe(0);
  });

  it('counts the other carriageway (under 60 m off) as the same road', () => {
    const seen = seenIndex([loop]);
    expect(sameShare(asRoute(line([0, 30], [3000, 30])), seen)).toBeGreaterThan(0.95);
  });

  it('gives the shared part of the length', () => {
    const seen = seenIndex([loop]);
    const half = [...line([0, 0], [1500, 0]), ...line([1500, 0], [1500, 1500]).slice(1)];
    const share = sameShare(asRoute(half), seen);
    expect(share).toBeGreaterThan(0.4);
    expect(share).toBeLessThan(0.6);
  });
});

describe('spurKm', () => {
  it('is 0 when the route passes straight through the via point', () => {
    expect(spurKm(line([0, 0], [4000, 0]), ll(2000, 0))).toBe(0);
  });

  it('measures a road ridden out to the via point and straight back', () => {
    const out = line([0, 0], [2000, 0]);
    const stub = line([2000, 0], [2000, 1000]).slice(1);
    const back = [...stub].reverse().slice(1);
    const on = line([2000, 0], [4000, 0]);
    const coords = [...out, ...stub, ...back, ...on];
    const km = spurKm(coords, ll(2000, 1000));
    expect(km).toBeGreaterThan(0.9);
    expect(km).toBeLessThan(1.1);
  });

  it('finds a stub whose way back runs on the other carriageway for a while', () => {
    // in on the side road to a dual road, U-turn there, back on the far carriageway 100 m off, then the side road again
    const out = line([0, 0], [2000, 0]);
    const stub = line([2000, 0], [2000, 1000]).slice(1);
    const far = [...line([2000, 1000], [2100, 1000]).slice(1), ...line([2100, 1000], [2100, 400]).slice(1), ...line([2100, 400], [2000, 300]).slice(1)];
    const back = line([2000, 300], [2000, 0]).slice(1);
    const on = line([2000, 0], [2000, -3000]).slice(1);
    const km = spurKm([...out, ...stub, ...far, ...back, ...on], ll(2000, 1000));
    expect(km).toBeGreaterThan(0.9);
    expect(km).toBeLessThan(1.1);
  });

  it('is 0 when the via point is not on the route', () => {
    expect(spurKm(line([0, 0], [4000, 0]), ll(2000, 5000))).toBe(0);
  });
});
