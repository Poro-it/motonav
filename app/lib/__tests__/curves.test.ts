import { describe, expect, it } from 'vitest';
import { bendWords, findBends, gradeOf, limitAt, type Bend } from '../curves';
import { measure, type LonLat } from '../nav';

const LAT0 = 59;
let LON0 = 24;
// metres east / north of a point in Estonia, as lon/lat
const ll = (x: number, y: number): LonLat => [LON0 + x / (111320 * Math.cos((LAT0 * Math.PI) / 180)), LAT0 + y / 110570];

// 500 m east, a bend of `radius` turning `deg` degrees (left or right), then 500 m straight on.
function road(radius: number, deg: number, dir: 'left' | 'right'): LonLat[] {
  const pts: LonLat[] = [];
  for (let x = 0; x <= 500; x += 10) pts.push(ll(x, 0));
  const s = dir === 'left' ? 1 : -1;
  const turn = (deg * Math.PI) / 180;
  const arc = Math.max(4, Math.ceil((radius * turn) / 5));
  // the centre is `radius` to the left (or right) of the road at x = 500
  for (let i = 1; i <= arc; i++) {
    const a = (turn * i) / arc;
    pts.push(ll(500 + radius * Math.sin(a), s * radius * (1 - Math.cos(a))));
  }
  const [ex, ey] = [500 + radius * Math.sin(turn), s * radius * (1 - Math.cos(turn))];
  for (let d = 10; d <= 500; d += 10) pts.push(ll(ex + d * Math.cos(turn), ey + s * d * Math.sin(turn)));
  return pts;
}

const bend = (over: Partial<Bend>): Bend => ({ fromKm: 0, apexKm: 0.1, toKm: 0.2, dir: 'left', radiusM: 100, turnDeg: 60, shape: '', safeKmh: 60, ...over });

describe('findBends', () => {
  it('finds nothing on a straight road or a very short line', () => {
    const line = Array.from({ length: 200 }, (_, i) => ll(i * 10, 0));
    expect(findBends(line, measure(line))).toEqual([]);
    const short = [ll(0, 0), ll(30, 0), ll(30, 30)];
    expect(findBends(short, measure(short))).toEqual([]);
  });

  // At 24 E a road heading north once read about 20 degrees off (east-west
  // metres were taken from the whole longitude); this guards the fix.
  it('finds a 90 degree left bend at 24 E with its true angle', () => {
    LON0 = 24;
    const line = road(50, 90, 'left');
    const [b] = findBends(line, measure(line));
    expect(b.turnDeg).toBeGreaterThan(80);
    expect(b.turnDeg).toBeLessThan(100);
  });

  it('finds a 90 degree left bend with its radius and safe speed (near 0 E, where the skew is nil)', () => {
    LON0 = 0.01;
    const line = road(50, 90, 'left');
    const bends = findBends(line, measure(line));
    expect(bends).toHaveLength(1);
    const [b] = bends;
    expect(b.dir).toBe('left');
    expect(b.turnDeg).toBeGreaterThan(75);
    expect(b.turnDeg).toBeLessThan(105);
    expect(b.radiusM).toBeGreaterThan(35);
    expect(b.radiusM).toBeLessThan(70);
    expect(b.apexKm).toBeGreaterThan(0.48);
    expect(b.apexKm).toBeLessThan(0.6);
    expect(b.safeKmh).toBe(Math.round(Math.sqrt(3 * b.radiusM) * 3.6));
    LON0 = 24;
  });

  it('tells a right bend from a left one', () => {
    const line = road(50, 90, 'right');
    expect(findBends(line, measure(line)).map((b) => b.dir)).toEqual(['right']);
  });

  it('ignores a long sweeping curve', () => {
    const line = road(1000, 30, 'left');
    expect(findBends(line, measure(line))).toEqual([]);
  });

  it('ignores a small kink under 20 degrees', () => {
    const line = road(40, 12, 'left');
    expect(findBends(line, measure(line))).toEqual([]);
  });

  it('leaves out a turn at a junction (the turn prompt covers it)', () => {
    const line = road(50, 90, 'left');
    const along = measure(line);
    const apex = findBends(line, along)[0].apexKm;
    const at = along.findIndex((km) => km >= apex);
    expect(findBends(line, along, [{ at, sign: -2, name: '', ref: '' }])).toEqual([]);
    // a slight "keep" (sign 1) is not a junction turn
    expect(findBends(line, along, [{ at, sign: 1, name: '', ref: '' }])).toHaveLength(1);
  });
});

describe('gradeOf', () => {
  it('calls a tight bend that turns a long way a hairpin', () => {
    expect(gradeOf(bend({ turnDeg: 150, safeKmh: 30 }), 90, 0)).toBe('hairpin');
    expect(gradeOf(bend({ turnDeg: 100, safeKmh: 30 }), 90, 0)).not.toBe('hairpin');
  });
  it('grades against the speed limit', () => {
    expect(gradeOf(bend({ safeKmh: 100 }), 80, 0)).toBeNull();
    expect(gradeOf(bend({ safeKmh: 80 }), 80, 0)).toBe('fast');
    expect(gradeOf(bend({ safeKmh: 60 }), 80, 0)).toBe('medium');
    expect(gradeOf(bend({ safeKmh: 40 }), 80, 0)).toBe('slow');
  });
  it('uses the rider\'s speed with no limit, and 80 km/h when the rider is slow', () => {
    expect(gradeOf(bend({ safeKmh: 90 }), null, 100)).toBe('fast');
    expect(gradeOf(bend({ safeKmh: 95 }), null, 20)).toBeNull();
    expect(gradeOf(bend({ safeKmh: 90 }), null, 20)).toBe('fast');
    expect(gradeOf(bend({ safeKmh: 40 }), null, 20)).toBe('slow');
  });
});

describe('limitAt', () => {
  const limits: [number, number, number][] = [
    [0, 5, 50],
    [5, 10, 90],
    [12, 20, 70],
  ];
  it('finds the limit of the stretch', () => {
    expect(limitAt(limits, 3)).toBe(50);
    expect(limitAt(limits, 7)).toBe(90);
    expect(limitAt(limits, 20)).toBe(70);
  });
  it('gives null in a gap, past the end, or with no data', () => {
    expect(limitAt(limits, 11)).toBeNull();
    expect(limitAt(limits, 25)).toBeNull();
    expect(limitAt(undefined, 3)).toBeNull();
    expect(limitAt([], 3)).toBeNull();
  });
});

describe('bendWords', () => {
  it('says the grade, the side and the shape', () => {
    expect(bendWords('slow', bend({ dir: 'left', shape: 'tightens' }))).toBe('Slow left, tightens');
    expect(bendWords('hairpin', bend({ dir: 'right' }))).toBe('Hairpin right');
    expect(bendWords('fast', bend({ dir: 'right', shape: 'opens' }))).toBe('Fast right, opens');
  });
});
