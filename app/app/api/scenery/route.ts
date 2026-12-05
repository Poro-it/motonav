import { CLOSED_COUNTRIES } from '@/lib/routing';
import { authOn, rider } from '@/lib/session';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { NextResponse } from 'next/server';

// Scored roads for the map's scenery layer, cut to the part of the map on
// screen. The data is one small file per map tile, written by
// routing/score_scenery.py, so nothing large is held in memory.
//
// GET ?bbox=west,south,east,north&zoom=11  ->  GeoJSON lines with a score 0..10

type Row = [number, number, number[]]; // score, class (0 main, 1 tertiary, 2 minor), lon/lat pairs
const TILE_LON = 0.5;
const TILE_LAT = 0.25;
const MAX_TILES = 40;
const MAX_ROADS = 6000;

// A few recently used tiles, so panning does not re-read the same files.
const cache = new Map<string, { at: number; rows: Row[] }>();
function tile(file: string): Row[] {
  const hit = cache.get(file);
  const at = statSync(file).mtimeMs;
  if (hit && hit.at === at) return hit.rows;
  let rows: Row[] = [];
  try {
    rows = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    /* a damaged tile only leaves a gap in the layer */
  }
  cache.set(file, { at, rows });
  if (cache.size > 24) cache.delete(cache.keys().next().value!);
  return rows;
}

// Zoomed far out the view covers too many tiles to read one by one. For that
// each region keeps a thinned copy of its bigger roads in memory, built on
// first use and rebuilt when the data is re-exported.
const overviews = new Map<string, { sig: string; rows: Row[] }>();
function overview(dir: string, region: string): Row[] {
  const folder = join(dir, region);
  const files = readdirSync(folder).filter((f) => f.endsWith('.json'));
  const sig = `${files.length}:${statSync(folder).mtimeMs}`;
  const hit = overviews.get(region);
  if (hit && hit.sig === sig) return hit.rows;
  const rows: Row[] = [];
  for (const f of files) {
    let all: Row[] = [];
    try {
      all = JSON.parse(readFileSync(join(folder, f), 'utf8'));
    } catch {
      continue;
    }
    for (const [score, cls, flat] of all) {
      if (cls > 1) continue;
      // every third point, ends kept: plenty for a country-wide view
      const thin: number[] = [];
      for (let i = 0; i < flat.length; i += 6) thin.push(flat[i], flat[i + 1]);
      if (flat.length % 6 !== 2) thin.push(flat[flat.length - 2], flat[flat.length - 1]);
      rows.push([score, cls, thin]);
    }
  }
  overviews.set(region, { sig, rows });
  return rows;
}

export async function GET(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  const allMaps = user.admin || !authOn();
  const q = new URL(req.url).searchParams;
  const box = (q.get('bbox') ?? '').split(',').map(Number);
  const zoom = Number(q.get('zoom'));
  if (box.length !== 4 || !box.every(Number.isFinite) || !Number.isFinite(zoom) || box[0] >= box[2] || box[1] >= box[3])
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  const [w, s, e, n] = box;
  // Zoomed out, only the bigger roads: the small ones would be a smear.
  const maxClass = zoom >= 10.5 ? 2 : zoom >= 8 ? 1 : 0;

  const dir = join(process.cwd(), 'data', 'scenery');
  const regions = existsSync(dir) ? readdirSync(dir) : [];
  // A road is filed under the tile of its first point, so look one tile wider.
  const x0 = Math.floor(w / TILE_LON) - 1;
  const x1 = Math.floor(e / TILE_LON) + 1;
  const y0 = Math.floor(s / TILE_LAT) - 1;
  const y1 = Math.floor(n / TILE_LAT) + 1;
  const wide = (x1 - x0 + 1) * (y1 - y0 + 1) > MAX_TILES;
  const limit = wide ? 40000 : MAX_ROADS;

  const features: object[] = [];
  let cut = false;
  outer: for (const region of regions) {
    if (!/^[a-z0-9-]+$/.test(region)) continue;
    // a country that is on the server but not open yet: admins only
    if (!allMaps && CLOSED_COUNTRIES.includes(region)) continue;
    // One pass over the region's overview when zoomed out, else tile by tile.
    const sources: (() => Row[])[] = [];
    if (wide) sources.push(() => overview(dir, region));
    else
      for (let x = x0; x <= x1; x++)
        for (let y = y0; y <= y1; y++) {
          const file = join(dir, region, `${x}_${y}.json`);
          if (existsSync(file)) sources.push(() => tile(file));
        }
    for (const rows of sources) {
      {
        for (const [score, cls, flat] of rows()) {
          if (cls > maxClass) continue;
          // keep roads with any point inside the view
          let inside = false;
          for (let i = 0; i < flat.length; i += 2) {
            if (flat[i] >= w && flat[i] <= e && flat[i + 1] >= s && flat[i + 1] <= n) {
              inside = true;
              break;
            }
          }
          if (!inside) continue;
          const coordinates: number[][] = [];
          for (let i = 0; i < flat.length; i += 2) coordinates.push([flat[i], flat[i + 1]]);
          features.push({ type: 'Feature', properties: { s: score }, geometry: { type: 'LineString', coordinates } });
          if (features.length >= limit) {
            cut = true;
            break outer;
          }
        }
      }
    }
  }
  return NextResponse.json({ type: 'FeatureCollection', features, zoomIn: cut });
}
