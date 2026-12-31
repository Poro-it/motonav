import { closedFor, riderLevel } from '@/lib/mapAccess';
import { rider } from '@/lib/session';
import { readdir, readFile, stat } from 'node:fs/promises';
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
// Zoomed far out: the best-scored roads, and no more than this many per answer.
const MAX_WIDE_ROADS = 8000;

const DIR = join(process.cwd(), 'data', 'scenery');

// The region folders and the tile files in each, looked up again when a folder changes (a data push).
const listing = new Map<string, { at: number; files: Set<string> }>();
async function filesOf(region: string): Promise<{ at: number; files: Set<string> }> {
  const folder = join(DIR, region);
  const at = (await stat(folder)).mtimeMs;
  const hit = listing.get(region);
  if (hit && hit.at === at) return hit;
  const files = new Set((await readdir(folder)).filter((f) => f.endsWith('.json')));
  const out = { at, files };
  listing.set(region, out);
  return out;
}
async function regions(): Promise<string[]> {
  try {
    return (await readdir(DIR)).filter((r) => /^[a-z0-9-]+$/.test(r));
  } catch {
    return [];
  }
}

// A few recently used tiles, so panning does not re-read the same files.
const cache = new Map<string, { at: number; rows: Row[] }>();
async function tile(file: string): Promise<Row[]> {
  const hit = cache.get(file);
  let at = 0;
  try {
    at = (await stat(file)).mtimeMs;
  } catch {
    return [];
  }
  if (hit && hit.at === at) return hit.rows;
  let rows: Row[] = [];
  try {
    rows = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    /* a damaged tile only leaves a gap in the layer */
  }
  cache.set(file, { at, rows });
  if (cache.size > 24) cache.delete(cache.keys().next().value!);
  return rows;
}

// Zoomed far out the view covers too many tiles to read one by one. For that
// each region keeps a thinned copy of its bigger roads in memory, built on
// first use and rebuilt when the data is re-exported. The files are read one
// at a time without blocking other requests, and two requests at once share
// one build. All sixteen countries are close to five million roads, so they
// are packed in flat number arrays, not one object per road.
type Overview = {
  sig: string;
  box: number[]; // west, south, east, north of the whole region
  score: Float32Array;
  cls: Uint8Array;
  start: Uint32Array; // where each road's points begin in `points`; one more at the end
  points: Float32Array; // lon/lat pairs, 32-bit: about a metre off, at half the memory
  order: Uint32Array; // road numbers, best score first
};

// A number array that grows as it is filled.
class Grow<T extends Float32Array | Uint32Array | Uint8Array> {
  n = 0;
  constructor(public a: T) {}
  push(v: number) {
    if (this.n === this.a.length) {
      const b = new (this.a.constructor as new (n: number) => T)(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = v;
  }
  done(): T {
    return this.a.slice(0, this.n) as T;
  }
}

const overviews = new Map<string, Overview>();
const building = new Map<string, { sig: string; job: Promise<Overview> }>();
async function overview(region: string): Promise<Overview> {
  const { at, files } = await filesOf(region);
  const sig = `${files.size}:${at}`;
  const hit = overviews.get(region);
  if (hit && hit.sig === sig) return hit;
  const running = building.get(region);
  if (running && running.sig === sig) return running.job;
  const job = (async () => {
    const score = new Grow(new Float32Array(1 << 14));
    const cls = new Grow(new Uint8Array(1 << 14));
    const start = new Grow(new Uint32Array(1 << 14));
    const points = new Grow(new Float32Array(1 << 16));
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    const point = (lon: number, lat: number) => {
      points.push(lon);
      points.push(lat);
      if (lon < box[0]) box[0] = lon;
      if (lat < box[1]) box[1] = lat;
      if (lon > box[2]) box[2] = lon;
      if (lat > box[3]) box[3] = lat;
    };
    for (const f of files) {
      let all: Row[] = [];
      try {
        all = JSON.parse(await readFile(join(DIR, region, f), 'utf8'));
      } catch {
        continue;
      }
      for (const [s, c, flat] of all) {
        if (c > 1) continue;
        score.push(s);
        cls.push(c);
        start.push(points.n);
        // every third point, ends kept: plenty for a country-wide view
        for (let i = 0; i < flat.length; i += 6) point(flat[i], flat[i + 1]);
        if (flat.length % 6 !== 2) point(flat[flat.length - 2], flat[flat.length - 1]);
      }
    }
    start.push(points.n);
    const out: Overview = { sig, box, score: score.done(), cls: cls.done(), start: start.done(), points: points.done(), order: new Uint32Array(0) };
    // best first, so a wide view can stop once it has enough of a region
    const order = new Uint32Array(out.score.length);
    for (let i = 0; i < order.length; i++) order[i] = i;
    out.order = order.sort((a, b) => out.score[b] - out.score[a]);
    overviews.set(region, out);
    return out;
  })().finally(() => {
    if (building.get(region)?.job === job) building.delete(region);
  });
  building.set(region, { sig, job });
  return job;
}

export async function GET(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  const closed = (await closedFor(riderLevel(user))).map((c) => c.name);
  const q = new URL(req.url).searchParams;
  const box = (q.get('bbox') ?? '').split(',').map(Number);
  const zoom = Number(q.get('zoom'));
  if (box.length !== 4 || !box.every(Number.isFinite) || !Number.isFinite(zoom) || box[0] >= box[2] || box[1] >= box[3])
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  const [w, s, e, n] = box;
  // Zoomed out, only the bigger roads: the small ones would be a smear.
  const maxClass = zoom >= 10.5 ? 2 : zoom >= 8 ? 1 : 0;
  const inView = (lon: number, lat: number) => lon >= w && lon <= e && lat >= s && lat <= n;

  // A road is filed under the tile of its first point, so look one tile wider.
  const x0 = Math.floor(w / TILE_LON) - 1;
  const x1 = Math.floor(e / TILE_LON) + 1;
  const y0 = Math.floor(s / TILE_LAT) - 1;
  const y1 = Math.floor(n / TILE_LAT) + 1;
  const wide = (x1 - x0 + 1) * (y1 - y0 + 1) > MAX_TILES;
  const limit = wide ? MAX_WIDE_ROADS : MAX_ROADS;

  // Roads with any point inside the view, with the score and the line.
  const found: { s: number; line: () => number[][] }[] = [];
  let cut = false;
  outer: for (const region of await regions()) {
    // a country this rider's level does not reach yet
    if (closed.includes(region)) continue;
    if (wide) {
      // One pass over the region's overview, best first, stopping at the limit:
      // the regions together are cut to the best ones below.
      let o: Overview;
      try {
        o = await overview(region);
      } catch {
        continue; // a region whose folder went away during a data push
      }
      if (o.box[0] > e || o.box[2] < w || o.box[1] > n || o.box[3] < s) continue;
      let mine = 0;
      for (const r of o.order) {
        if (o.cls[r] > maxClass) continue;
        const a = o.start[r];
        const b = o.start[r + 1];
        let inside = false;
        for (let i = a; i < b; i += 2)
          if (inView(o.points[i], o.points[i + 1])) {
            inside = true;
            break;
          }
        if (!inside) continue;
        found.push({
          s: Math.round(o.score[r] * 100) / 100,
          line: () => {
            // rounded back to five decimals (about a metre)
            const coordinates: number[][] = [];
            for (let i = a; i < b; i += 2) coordinates.push([Math.round(o.points[i] * 1e5) / 1e5, Math.round(o.points[i + 1] * 1e5) / 1e5]);
            return coordinates;
          },
        });
        if (++mine >= limit) {
          cut = true;
          break;
        }
      }
      continue;
    }
    // Tile by tile, up to the limit.
    let files: Set<string>;
    try {
      files = (await filesOf(region)).files;
    } catch {
      continue;
    }
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) {
        const name = `${x}_${y}.json`;
        if (!files.has(name)) continue;
        for (const [score, cls, flat] of await tile(join(DIR, region, name))) {
          if (cls > maxClass) continue;
          let inside = false;
          for (let i = 0; i < flat.length; i += 2) {
            if (inView(flat[i], flat[i + 1])) {
              inside = true;
              break;
            }
          }
          if (!inside) continue;
          found.push({
            s: score,
            line: () => {
              const coordinates: number[][] = [];
              for (let i = 0; i < flat.length; i += 2) coordinates.push([flat[i], flat[i + 1]]);
              return coordinates;
            },
          });
          if (found.length >= limit) {
            cut = true;
            break outer;
          }
        }
      }
  }
  if (wide && found.length > limit) {
    found.sort((a, b) => b.s - a.s);
    found.length = limit;
    cut = true;
  }
  const features = found.map((f) => ({ type: 'Feature', properties: { s: f.s }, geometry: { type: 'LineString', coordinates: f.line() } }));
  return NextResponse.json({ type: 'FeatureCollection', features, zoomIn: cut });
}
