import { describe, expect, it } from 'vitest';
import { IRON_MAX_GAP_KM, IRON_MIN, IRON_RIDES, ironPlan, ironRide } from '../ironbutt';
import type { LonLat } from '../routing';

type Place = { name: string; alongKm: number; lon: number; lat: number };
const at = (alongKm: number, name = `km ${alongKm}`): Place => ({ name, alongKm, lon: 24 + alongKm / 100, lat: 59 });
const route = (km: number, hours = km / 100) => ({ km, hours, coords: [[24, 59], [26, 60]] as LonLat[] });
const ss1600 = ironRide('ss1600')!;

describe('ironRide', () => {
  it('finds the rides by id and nothing else', () => {
    expect(ss1600.km).toBe(1610);
    expect(ironRide('bb2500')?.hours).toBe(36);
    expect(ironRide('nope')).toBeNull();
    expect(ironRide(undefined)).toBeNull();
    expect(IRON_RIDES).toHaveLength(3);
  });
  it('plans fuel receipts closer than the 563 km rule', () => {
    expect(IRON_MAX_GAP_KM).toBe(540);
  });
});

describe('ironPlan', () => {
  const fuel = [400, 800, 1200, 1600].map((km) => at(km));

  it('plans a clean SaddleSore 1600K with no warnings', () => {
    const p = ironPlan(ss1600, route(1700), fuel, [at(850, 'Turn')], at(0, 'Start'), at(1700, 'End'), null);
    expect(p.warnings).toEqual([]);
    expect(p.countedKm).toBe(1700);
    expect(p.receipts.map((r) => r.type)).toEqual(['start', 'fuel', 'fuel', 'turn', 'fuel', 'fuel', 'finish']);
    expect(p.receipts[0]).toMatchObject({ name: 'Start', atH: 0 });
    expect(p.receipts[1].atH).toBeCloseTo(4);
    // 12 minutes at the first stop and one meal (after 7 h) at the second
    expect(p.receipts[2].atH).toBeCloseTo(8.2);
    expect(p.receipts[3].atH).toBeCloseTo(8.2 + 0.2 + 1 / 3 + 0.5);
    // five receipt stops, two meals
    expect(p.rideH).toBeCloseTo(17);
    expect(p.stopH).toBeCloseTo(1 + 2 / 3);
    expect(p.spareH).toBeCloseTo(24 - 17 - 1 - 2 / 3);
  });

  it('merges the turnaround into a fuel stop right there', () => {
    const p = ironPlan(ss1600, route(1700), fuel, [at(801)], at(0), at(1700), null);
    expect(p.receipts.map((r) => r.type)).toEqual(['start', 'fuel', 'turn', 'fuel', 'fuel', 'finish']);
  });

  it('leaves out fuel stations at the start and finish receipts', () => {
    const p = ironPlan(ss1600, route(1700), [at(2), ...fuel, at(1698)], [], at(0), at(1700), null);
    expect(p.receipts.filter((r) => r.type === 'fuel').map((r) => r.alongKm)).toEqual([400, 800, 1200, 1600]);
  });

  it('counts the distance from the start receipt, not the route start', () => {
    const p = ironPlan(ss1600, route(1700), fuel, [], at(150), at(1700), null);
    expect(p.countedKm).toBe(1550);
    expect(p.warnings[0]).toMatch(/^60 km short/);
  });

  it('warns about a ride that is short', () => {
    const p = ironPlan(ss1600, route(1600), fuel.slice(0, 3), [], at(0), at(1600), null);
    expect(p.warnings[0]).toMatch(/^10 km short: only 1600 km/);
  });

  it('warns about a ride with too little margin over the distance', () => {
    const p = ironPlan(ss1600, route(1650), fuel, [], at(0), at(1650), null);
    expect(p.warnings[0]).toContain(`plan at least ${Math.round(1610 * IRON_MIN)} km`);
  });

  it('warns about a gap over 563 km between receipts', () => {
    const p = ironPlan(ss1600, route(1700), [at(800), at(1200)], [], at(0), at(1700), null);
    expect(p.warnings.some((w) => w.startsWith('More than 563 km') && w.includes('km 800'))).toBe(true);
  });

  it('warns when the ride does not fit in the time', () => {
    const p = ironPlan(ss1600, route(1700, 23.5), fuel, [], at(0), at(1700), null);
    expect(p.spareH).toBeLessThan(0);
    expect(p.warnings).toContain('Does not fit in the time limit at legal speeds with these stops.');
  });

  it('warns when there is little time to spare', () => {
    const p = ironPlan(ss1600, route(1700, 21.5), fuel, [], at(0), at(1700), null);
    expect(p.spareH).toBeGreaterThan(0);
    expect(p.warnings).toContain('Under an hour and a half to spare: little room for traffic or weather.');
  });

  it('sleeps 6 h at the turnaround of a 36 h ride', () => {
    const bb = ironRide('bb2500')!;
    const stations = [400, 800, 1200, 1600, 2000, 2400].map((km) => at(km));
    const p = ironPlan(bb, route(2650), stations, [at(1300, 'Turn')], at(0), at(2650), null);
    const turn = p.receipts.findIndex((r) => r.type === 'turn');
    const legH = (p.receipts[turn + 1].alongKm - p.receipts[turn].alongKm) / 100;
    expect(p.receipts[turn + 1].atH - p.receipts[turn].atH).toBeCloseTo(legH + 0.2 + 6, 5);
    expect(p.stopH).toBeGreaterThan(6);
  });

  it('asks for a receipt somewhere when no station is near the start or end', () => {
    const r = route(1700);
    const p = ironPlan(ss1600, r, fuel, [], null, null, null);
    expect(p.receipts[0]).toMatchObject({ lon: 24, lat: 59 });
    expect(p.receipts[0].name).toMatch(/^No fuel station near the start/);
    expect(p.receipts.at(-1)).toMatchObject({ type: 'finish', lon: 26, lat: 60, alongKm: 1700 });
    expect(p.receipts.at(-1)!.name).toMatch(/^No fuel station near the end/);
  });

  it('passes on the fuel plan warning', () => {
    const p = ironPlan(ss1600, route(1700), fuel, [], at(0), at(1700), 'Fuel is tight');
    expect(p.warnings.at(-1)).toBe('Fuel is tight');
  });
});
