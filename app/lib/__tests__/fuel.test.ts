import { describe, expect, it } from 'vitest';
import { planningRange, thirst } from '../bike';
import { IRON_MAX_GAP_KM } from '../ironbutt';
import { planFuel, type Poi } from '../pois';

const station = (alongKm: number, name = 'Neste', offKm = 0.1): Poi => ({ kind: 'fuel', name, lon: 24 + alongKm / 100, lat: 59, alongKm, offKm });

describe('planningRange', () => {
  it('keeps the normal range with no fast range, or a fast range that is not shorter', () => {
    expect(planningRange(400, null, 120)).toBe(400);
    expect(planningRange(400, undefined, 120)).toBe(400);
    expect(planningRange(400, 450, 120)).toBe(400);
  });
  it('uses the normal range on back roads and the fast range on the motorway', () => {
    expect(planningRange(400, 300, 60)).toBe(400);
    expect(planningRange(400, 300, 70)).toBe(400);
    expect(planningRange(400, 300, 95)).toBe(300);
    expect(planningRange(400, 300, 130)).toBe(300);
  });
  it('blends in between', () => {
    expect(planningRange(400, 300, 82.5)).toBeCloseTo(350);
  });
  it('falls back to the normal range when the average speed is unknown', () => {
    expect(planningRange(400, 300, NaN)).toBe(400);
    expect(planningRange(400, 300, Infinity)).toBe(400);
  });
});

describe('thirst', () => {
  it('is 1 at 100 km/h and under, or with no fast range', () => {
    expect(thirst(400, 300, 50)).toBe(1);
    expect(thirst(400, 300, 100)).toBe(1);
    expect(thirst(400, null, 160)).toBe(1);
  });
  it('rises to range / fast range at 140 km/h', () => {
    expect(thirst(400, 300, 140)).toBeCloseTo(400 / 300);
    expect(thirst(400, 300, 180)).toBeCloseTo(400 / 300);
    expect(thirst(400, 300, 120)).toBeCloseTo(400 / 350);
  });
});

describe('planFuel', () => {
  it('needs no stop when the route fits in one tank', () => {
    expect(planFuel([station(100)], 300, 320, 400)).toEqual({ stops: [], warning: null });
  });

  it('takes the furthest roadside station inside the planning range', () => {
    const pois = [100, 250, 280, 500, 560, 700].map((km) => station(km));
    const plan = planFuel(pois, 800, 300, 375);
    expect(plan.warning).toBeNull();
    expect(plan.stops.map((s) => s.alongKm)).toEqual([280, 560]);
    expect(plan.stops.map((s) => s.sinceLastKm)).toEqual([280, 280]);
  });

  it('never leaves more than the planning range between stops', () => {
    const pois = Array.from({ length: 40 }, (_, i) => station(17 + i * 37));
    const plan = planFuel(pois, 1500, 300, 375);
    expect(plan.warning).toBeNull();
    let last = 0;
    for (const s of plan.stops) {
      expect(s.alongKm - last).toBeLessThanOrEqual(300);
      last = s.alongKm;
    }
    expect(1500 - last).toBeLessThanOrEqual(300);
  });

  it('prefers a station at the roadside over a detour further on', () => {
    const plan = planFuel([station(260, 'Road', 0.2), station(280, 'Detour', 2)], 500, 300, 375);
    expect(plan.stops[0].name).toBe('Road');
  });

  it('chooses the rider\'s chain when there is one in the later part of the tank', () => {
    const plan = planFuel([station(200, 'Circle K Tartu'), station(280, 'Neste')], 500, 300, 375, 0, [], ['circle k']);
    expect(plan.stops[0].name).toBe('Circle K Tartu');
  });

  it('stops at a station the route is sent through', () => {
    const fill = station(120, 'Chosen');
    const plan = planFuel([fill, station(280)], 400, 300, 375, 0, [[fill.lon, fill.lat]]);
    expect(plan.stops.map((s) => s.name)).toEqual(['Chosen']);
  });

  it('counts the km already ridden on this tank', () => {
    const plan = planFuel([station(50), station(90), station(350)], 400, 300, 375, 200);
    expect(plan.stops.map((s) => s.alongKm)).toEqual([90, 350]);
    expect(plan.stops[0].sinceLastKm).toBe(290);
  });

  it('warns when the only station is in the reserve', () => {
    const plan = planFuel([station(350)], 500, 300, 375);
    expect(plan.stops.map((s) => s.alongKm)).toEqual([350]);
    expect(plan.warning).toMatch(/^Fuel is tight: 350 km between stations after km 0/);
  });

  it('warns when no station is in reach at all', () => {
    const plan = planFuel([station(400)], 500, 300, 375);
    expect(plan.stops).toEqual([]);
    expect(plan.warning).toMatch(/No fuel station on this route within range after km 0/);
  });

  it('ignores places that are not fuel', () => {
    const plan = planFuel([{ ...station(200), kind: 'cafe' }], 500, 300, 375);
    expect(plan.stops).toEqual([]);
    expect(plan.warning).not.toBeNull();
  });

  // lib/plan.ts plans an Iron Butt ride with planKm = min(range less reserve, IRON_MAX_GAP_KM)
  it('keeps Iron Butt receipts inside the 563 km rule on a big tank', () => {
    expect(IRON_MAX_GAP_KM).toBeLessThan(563);
    const fullKm = 800;
    const planKm = Math.min(fullKm * 0.8, IRON_MAX_GAP_KM);
    const pois = Array.from({ length: 17 }, (_, i) => station(100 * (i + 1)));
    const plan = planFuel(pois, 1700, planKm, fullKm);
    expect(plan.warning).toBeNull();
    let last = 0;
    for (const s of plan.stops) {
      expect(s.alongKm - last).toBeLessThanOrEqual(IRON_MAX_GAP_KM);
      last = s.alongKm;
    }
    expect(1700 - last).toBeLessThanOrEqual(IRON_MAX_GAP_KM);
  });
});
