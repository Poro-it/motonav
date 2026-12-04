// Turns the rider's choices into a GraphHopper custom model.
// The base profile is the fastest legal route; everything here only makes
// roads less attractive, which is what the landmark speed-up requires.

export type Weights = { fast: number; scenery: number; curvy: number; sights: number };
export const TOTAL = 1000;
// Sights needs ranked places (not built yet); until then it cannot take points.
export const ACTIVE: (keyof Weights)[] = ['fast', 'curvy', 'scenery'];

const GRAVEL =
  'surface == GRAVEL || surface == FINE_GRAVEL || surface == COMPACTED || surface == UNPAVED || ' +
  'surface == DIRT || surface == GROUND || surface == GRASS || surface == SAND || road_class == TRACK';

// Gravel off, gravel on, or gravel with the rough forest tracks too
// (OpenStreetMap tracktype grade4 and grade5: soft, rutted, often grass).
export type Gravel = boolean | 'rough';

const mul = (strength: number, share: number) => Math.max(0.05, 1 - strength * share).toFixed(2);

// `scored` says whether the engine's map carries scenery scores; a model
// that names a value the map lacks is refused.
export function buildCustomModel(w: Weights, gravel: Gravel, scored = false) {
  const curvy = Math.min(1, Math.max(0, w.curvy / TOTAL));
  const scenery = scored ? Math.min(1, Math.max(0, w.scenery / TOTAL)) : 0;
  const priority: Record<string, string>[] = [];
  if (curvy > 0.01) {
    priority.push(
      { if: 'curvature > 0.97', multiply_by: mul(0.75, curvy) },
      { else_if: 'curvature > 0.92', multiply_by: mul(0.4, curvy) },
      // Riders' rule: the longer the road number, the better the road. The
      // digit count arrives in max_length (see routing/tag_road_numbers.py):
      // 1 no number, 2 one or two digits, 3 three, 4 four, 5 five or more.
      // Finland's four- and five-digit connecting roads are the ones to ride.
      // A road with no number is often a private lane, so it ranks last, but
      // stays usable to get out of town and to the door.
      { if: 'road_class == MOTORWAY || road_class == TRUNK', multiply_by: mul(0.85, curvy) },
      { else_if: 'max_length < 1.5', multiply_by: mul(0.7, curvy) },
      { else_if: 'max_length < 2.5', multiply_by: mul(0.55, curvy) },
      { else_if: 'max_length < 3.5', multiply_by: mul(0.35, curvy) },
      { else_if: 'max_length < 5.5', multiply_by: '1.00' },
      { else: '', multiply_by: mul(0.7, curvy) },
      { if: 'urban_density != RURAL', multiply_by: mul(0.6, curvy) },
    );
  }
  if (scenery > 0.01) {
    // Scenery score 0..10 per road (routing/score_scenery.py), carried in
    // max_height as 1 + score * 0.4. The plainer the road, the less wanted.
    priority.push(
      { if: 'max_height < 1.75', multiply_by: mul(0.8, scenery) }, // score under 2
      { else_if: 'max_height < 2.55', multiply_by: mul(0.65, scenery) }, // under 4
      { else_if: 'max_height < 3.35', multiply_by: mul(0.45, scenery) }, // under 6
      { else_if: 'max_height < 4.15', multiply_by: mul(0.2, scenery) }, // under 8
    );
    // A rider asking for scenery is not asking for the highway: without this
    // a plain highway and a plain back road rank the same, and speed wins.
    priority.push({ if: 'road_class == MOTORWAY || road_class == TRUNK || road_class == PRIMARY', multiply_by: mul(0.6, scenery) });
  }
  if (!gravel) priority.push({ if: GRAVEL, multiply_by: '0.05' });
  // `rough` is not part of the engine's model: it tells lib/routing.ts to ask
  // for the profile that has the rough tracks open (routing/moto_rough.json).
  return { priority, ...(gravel === 'rough' ? { rough: true } : {}) };
}

// Move one slider; the other active sliders give or take points in proportion
// so the total stays at 1000.
export function rebalance(w: Weights, key: keyof Weights, value: number): Weights {
  if (!ACTIVE.includes(key)) return w;
  const v = Math.round(Math.min(TOTAL, Math.max(0, value)));
  const others = ACTIVE.filter((k) => k !== key);
  const rest = TOTAL - v;
  const sum = others.reduce((s, k) => s + w[k], 0);
  const next: Weights = { fast: 0, scenery: 0, curvy: 0, sights: 0, [key]: v };
  let given = 0;
  others.forEach((k, i) => {
    const share =
      i === others.length - 1
        ? rest - given
        : Math.round(sum > 0 ? (rest * w[k]) / sum : rest / others.length);
    next[k] = share;
    given += share;
  });
  return next;
}
