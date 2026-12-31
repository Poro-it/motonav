import { describe, expect, it } from 'vitest';
import { ACTIVE, TOTAL, buildCustomModel, rebalance, type Weights } from '../model';

const w = (over: Partial<Weights>): Weights => ({ fast: 0, scenery: 0, curvy: 0, sights: 0, ...over });
const factors = (m: { priority: Record<string, string>[] }) => m.priority.map((r) => Number(r.multiply_by));

describe('buildCustomModel', () => {
  it('only shuts gravel off for the fastest route', () => {
    const m = buildCustomModel(w({ fast: 1000 }), false);
    expect(m.priority).toHaveLength(1);
    expect(m.priority[0].if).toContain('surface == GRAVEL');
    expect(m.priority[0].multiply_by).toBe('0.05');
    expect(m).not.toHaveProperty('rough');
  });

  it('leaves gravel open when asked, and flags the rough tracks', () => {
    expect(buildCustomModel(w({ fast: 1000 }), true).priority).toEqual([]);
    const rough = buildCustomModel(w({ fast: 1000 }), 'rough');
    expect(rough.priority).toEqual([]);
    expect(rough.rough).toBe(true);
  });

  it('weighs curvy roads and road numbers in proportion to the slider', () => {
    const full = buildCustomModel(w({ curvy: 1000 }), true);
    expect(full.priority[0]).toEqual({ if: 'curvature > 0.97', multiply_by: '0.25' });
    expect(full.priority.find((r) => r.if?.startsWith('road_class == MOTORWAY'))?.multiply_by).toBe('0.15');
    const half = buildCustomModel(w({ curvy: 500, fast: 500 }), true);
    expect(half.priority[0].multiply_by).toBe('0.63');
  });

  it('uses scenery only on a map that carries scenery scores', () => {
    expect(buildCustomModel(w({ scenery: 1000 }), true, false).priority).toEqual([]);
    const scored = buildCustomModel(w({ scenery: 1000 }), true, true);
    expect(scored.priority.some((r) => (r.if ?? r.else_if)?.startsWith('max_height'))).toBe(true);
  });

  // The engine's landmark speed-up needs a model that only makes roads less attractive.
  it('never makes a road more attractive than the base profile', () => {
    for (const weights of [w({ curvy: 1000 }), w({ scenery: 1000 }), w({ curvy: 400, scenery: 400, fast: 200 }), w({ curvy: 5000 })])
      for (const gravel of [false, true, 'rough'] as const)
        for (const f of factors(buildCustomModel(weights, gravel, true))) {
          expect(f).toBeGreaterThanOrEqual(0.05);
          expect(f).toBeLessThanOrEqual(1);
        }
  });
});

describe('rebalance', () => {
  const sum = (x: Weights) => ACTIVE.reduce((s, k) => s + x[k], 0);

  it('keeps the total at 1000', () => {
    for (const v of [0, 1, 333, 500, 999, 1000]) expect(sum(rebalance(w({ fast: 400, curvy: 300, scenery: 300 }), 'curvy', v))).toBe(TOTAL);
  });

  it('shares the rest in proportion to the other sliders', () => {
    expect(rebalance(w({ fast: 600, curvy: 200, scenery: 200 }), 'curvy', 400)).toEqual(w({ fast: 450, curvy: 400, scenery: 150 }));
  });

  it('splits evenly when the others are all at zero', () => {
    expect(rebalance(w({ curvy: 1000 }), 'curvy', 0)).toEqual(w({ fast: 500, scenery: 500 }));
  });

  it('clamps the value and ignores a slider that is not active', () => {
    expect(rebalance(w({ fast: 1000 }), 'curvy', 1500)).toEqual(w({ curvy: 1000 }));
    expect(rebalance(w({ fast: 1000 }), 'curvy', -5)).toEqual(w({ fast: 1000 }));
    const before = w({ fast: 1000 });
    expect(rebalance(before, 'sights', 300)).toBe(before);
  });
});
