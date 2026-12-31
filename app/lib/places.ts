// Cities, towns and villages from the map data (routing/export_places.py):
// names for the places along a route, and a town search that needs no
// outside service.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

type LonLat = [number, number];
type Row = [number, number, string, number]; // lon, lat, name, size (3 city, 2 town, 1 village)

let rows: Row[] = [];
let byCountry: { country: string; rows: Row[] }[] = [];
let loaded = '';

// `closed`: countries (data file names) this rider may not use; their places are left out.
function all(closed: string[] = []): Row[] {
  const dir = join(process.cwd(), 'data');
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => /^places-.*\.json$/.test(f))
        .map((f) => join(dir, f))
    : [];
  const sig = files.map((f) => `${f}:${statSync(f).mtimeMs}`).join('|');
  if (sig !== loaded) {
    rows = [];
    byCountry = [];
    for (const f of files) {
      try {
        const list = JSON.parse(readFileSync(f, 'utf8')) as Row[];
        rows.push(...list);
        byCountry.push({ country: /places-(.*)\.json$/.exec(f)?.[1] ?? '', rows: list });
      } catch {
        /* a damaged file only costs the names */
      }
    }
    loaded = sig;
  }
  return closed.length ? byCountry.filter((c) => !closed.includes(c.country)).flatMap((c) => c.rows) : rows;
}

const km = (a: LonLat, r: Row) => {
  const x = (r[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180) * 111.32;
  const y = (r[1] - a[1]) * 110.57;
  return Math.hypot(x, y);
};

// The place a rider would name for this spot: a town within 20 km beats a
// nearer village, a city within 30 km beats both.
export function nearestPlace(p: LonLat): { name: string; km: number } | null {
  let best: { name: string; km: number; score: number } | null = null;
  for (const r of all()) {
    if (Math.abs(r[1] - p[1]) > 0.3) continue;
    const d = km(p, r);
    const reach = r[3] === 3 ? 30 : r[3] === 2 ? 20 : 10;
    if (d > reach) continue;
    const score = d / reach - r[3] * 0.2;
    if (!best || score < best.score) best = { name: r[2], km: Math.round(d * 10) / 10, score };
  }
  return best && { name: best.name, km: best.km };
}

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

// Towns and villages whose name starts with the query; bigger and nearer first.
export function searchPlaces(query: string, near: LonLat | null, limit: number, closed: string[] = []) {
  const q = fold(query.trim());
  if (q.length < 2) return [];
  return all(closed)
    .filter((r) => fold(r[2]).startsWith(q))
    .map((r) => ({ name: r[2], lat: r[1], lon: r[0], size: r[3], km: near ? km(near, r) : 0 }))
    .sort((a, b) => Number(fold(b.name) === q) - Number(fold(a.name) === q) || b.size - a.size || a.km - b.km)
    .slice(0, limit)
    .map(({ name, lat, lon, size }) => ({ name: `${name} (${size === 3 ? 'city' : size === 2 ? 'town' : 'village'})`, lat, lon }));
}
