// Points on roads with four-digit or longer numbers, used as loop turning
// points. The files are produced by routing/export_good_roads.py; without
// them loops still work, they are just placed by compass direction alone.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

type LonLat = [number, number];
type Point = [number, number, number]; // lon, lat, gravel flag

const CELL = 0.1; // degrees; about 11 km north-south
let grid: Map<string, Point[]> | null = null;

function load() {
  const g = new Map<string, Point[]>();
  const dir = join(process.cwd(), 'data');
  if (existsSync(dir)) {
    for (const file of readdirSync(dir)) {
      if (!/^good-roads-.*\.json$/.test(file)) continue;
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

const kmBetween = (a: LonLat, b: number[]) => {
  const x = (b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180) * 111.32;
  const y = (b[1] - a[1]) * 110.57;
  return Math.hypot(x, y);
};

// Nearest good-road point within maxKm, or null.
export function nearestGoodRoad(p: LonLat, maxKm: number, gravelOk: boolean): LonLat | null {
  grid ??= load();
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
