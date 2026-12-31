// Points on roads worth riding, used as loop turning points: roads ranked
// good by their number (good-roads-*.json, from routing/export_good_roads.py)
// and small roads with a high scenery score (scenic-roads-*.json, from
// routing/score_scenery.py). Without the files loops still work, they are
// just placed by compass direction alone.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

type LonLat = [number, number];
type Point = [number, number, number, number?]; // lon, lat, gravel flag, scenery score (scenic files)

const CELL = 0.1; // degrees; about 11 km north-south
let grid: Map<string, Point[]> | null = null;
let scenic: Map<string, Point[]> | null = null;

function load(files: RegExp) {
  const g = new Map<string, Point[]>();
  const dir = join(process.cwd(), 'data');
  if (existsSync(dir)) {
    for (const file of readdirSync(dir)) {
      if (!files.test(file)) continue;
      try {
        for (const p of JSON.parse(readFileSync(join(dir, file), 'utf8')) as Point[]) {
          const key = `${Math.floor(p[0] / CELL)},${Math.floor(p[1] / CELL)}`;
          let cell = g.get(key);
          if (!cell) g.set(key, (cell = []));
          cell.push(p);
        }
      } catch {
        /* a damaged file only costs the better turning points */
      }
    }
  }
  return g;
}

const kmBetween = (a: LonLat, b: Point) => {
  const x = (b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180) * 111.32;
  const y = (b[1] - a[1]) * 110.57;
  return Math.hypot(x, y);
};

// Nearest good-road point within maxKm, or null.
export function nearestGoodRoad(p: LonLat, maxKm: number, gravelOk: boolean): LonLat | null {
  grid ??= load(/^good-roads-.*\.json$/);
  if (!grid.size) return null;
  const cx = Math.floor(p[0] / CELL);
  const cy = Math.floor(p[1] / CELL);
  const ry = Math.ceil(maxKm / 11) + 1;
  const rx = Math.ceil(maxKm / (11 * Math.cos((p[1] * Math.PI) / 180))) + 1;
  let best: LonLat | null = null;
  let bestKm = maxKm;
  for (let x = cx - rx; x <= cx + rx; x++) {
    for (let y = cy - ry; y <= cy + ry; y++) {
      for (const c of grid.get(`${x},${y}`) ?? []) {
        if (c[2] && !gravelOk) continue;
        const d = kmBetween(p, c);
        if (d < bestKm) {
          bestKm = d;
          best = [c[0], c[1]];
        }
      }
    }
  }
  return best;
}

// The most scenic small road near `p`, within maxKm, or null. A better score
// is worth going further for: each point of score counts like a quarter of
// the reach.
export function scenicRoadNear(p: LonLat, maxKm: number, gravelOk: boolean): LonLat | null {
  scenic ??= load(/^scenic-roads-.*\.json$/);
  if (!scenic.size) return null;
  const cx = Math.floor(p[0] / CELL);
  const cy = Math.floor(p[1] / CELL);
  const ry = Math.ceil(maxKm / 11) + 1;
  const rx = Math.ceil(maxKm / (11 * Math.cos((p[1] * Math.PI) / 180))) + 1;
  let best: LonLat | null = null;
  let bestWorth = -Infinity;
  for (let x = cx - rx; x <= cx + rx; x++) {
    for (let y = cy - ry; y <= cy + ry; y++) {
      for (const c of scenic.get(`${x},${y}`) ?? []) {
        if (c[2] && !gravelOk) continue;
        const d = kmBetween(p, c);
        if (d > maxKm) continue;
        const worth = (c[3] ?? 7) - (4 * d) / maxKm;
        if (worth > bestWorth) {
          bestWorth = worth;
          best = [c[0], c[1]];
        }
      }
    }
  }
  return best;
}

// Riding roads within maxKm of p, the best few of each 10 km square, with what each is worth in km of way round.
export function ridingRoadsNear(p: LonLat, maxKm: number): { p: LonLat; worth: number }[] {
  grid ??= load(/^good-roads-.*\.json$/);
  scenic ??= load(/^scenic-roads-.*\.json$/);
  const cx = Math.floor(p[0] / CELL);
  const cy = Math.floor(p[1] / CELL);
  const ry = Math.ceil(maxKm / 11) + 1;
  const rx = Math.ceil(maxKm / (11 * Math.cos((p[1] * Math.PI) / 180))) + 1;
  const out: { p: LonLat; worth: number }[] = [];
  for (let x = cx - rx; x <= cx + rx; x++)
    for (let y = cy - ry; y <= cy + ry; y++) {
      const here = [
        ...(grid.get(`${x},${y}`) ?? []).map((c) => ({ c, worth: 6 })),
        ...(scenic.get(`${x},${y}`) ?? []).map((c) => ({ c, worth: (c[3] ?? 7) - 3 })),
      ].filter(({ c }) => !c[2] && kmBetween(p, c) <= maxKm);
      here.sort((a, b) => b.worth - a.worth);
      out.push(...here.slice(0, 2).map(({ c, worth }) => ({ p: [c[0], c[1]] as LonLat, worth })));
    }
  return out;
}
