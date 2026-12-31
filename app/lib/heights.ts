// The height profile of a route, read in the browser from the same public
// height tiles the map draws its 3D ground and height lines from (Terrarium
// format: height = R * 256 + G + B / 256 - 32768 metres).
import type { LonLat } from './nav';

const TILE = (z: number, x: number, y: number) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
// The tiles here are a radar survey of the surface, forests and buildings
// included: every forest edge is a 10-20 m step. So the line is read every
// 50 m, smoothed over 400 m, and climbing counted in steps of 10 m. Measured
// 2026-12-13: a 127 km loop round Tallinn (ground 7-70 m) gave 154 m of
// climb the old way (600 samples, 5 m steps) and 95 m now; Honningsvåg to
// Nordkapp keeps its real climbs (714 m before, 634 m now).
const SAMPLE_M = 50;
const MAX_SAMPLES = 6000; // past 300 km the samples spread out
const SMOOTH_M = 400;
const STEP_M = 10;
const DRAWN = 600; // points in the drawn line
const MAX_TILES = 120; // a long ride is read from coarser tiles rather than from hundreds of them

export type HeightProfile = {
  km: number[];
  m: number[];
  climb: number;
  descent: number;
  top: { km: number; m: number };
  low: { km: number; m: number };
};

const tileXY = (lon: number, lat: number, z: number) => {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const r = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  return { x, y };
};

async function readTile(url: string, signal: AbortSignal): Promise<ImageData | null> {
  try {
    const res = await fetch(url, { signal });
    if (!res.ok) return null;
    const bmp = await createImageBitmap(await res.blob());
    const canvas = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  } catch {
    return null;
  }
}

// `along` is lib/nav's measure(coords). Null when the tiles cannot be had.
export async function heightProfile(coords: LonLat[], along: number[], signal: AbortSignal): Promise<HeightProfile | null> {
  const total = along[along.length - 1] ?? 0;
  if (coords.length < 2 || total <= 0) return null;
  const count = Math.min(MAX_SAMPLES, Math.max(60, Math.round((total * 1000) / SAMPLE_M) + 1));
  const kms: number[] = [];
  const pts: LonLat[] = [];
  let seg = 0;
  for (let i = 0; i < count; i++) {
    const km = (total * i) / (count - 1);
    while (seg < coords.length - 2 && along[seg + 1] < km) seg++;
    const a = coords[seg];
    const b = coords[seg + 1];
    const len = along[seg + 1] - along[seg];
    const t = len > 0 ? Math.min(1, Math.max(0, (km - along[seg]) / len)) : 0;
    kms.push(km);
    pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  // the finest zoom that keeps the number of tiles sensible
  let z = 12;
  const tilesAt = (zz: number) => new Set(pts.map((p) => { const { x, y } = tileXY(p[0], p[1], zz); return `${Math.floor(x)}/${Math.floor(y)}`; }));
  while (z > 7 && tilesAt(z).size > MAX_TILES) z--;
  const keys = [...tilesAt(z)];
  const tiles = new Map<string, ImageData | null>();
  // six at a time, as a browser would for the map
  for (let i = 0; i < keys.length; i += 6) {
    if (signal.aborted) return null;
    const batch = keys.slice(i, i + 6);
    const got = await Promise.all(batch.map((k) => { const [x, y] = k.split('/'); return readTile(TILE(z, Number(x), Number(y)), signal); }));
    batch.forEach((k, n) => tiles.set(k, got[n]));
  }
  const m: number[] = [];
  for (const p of pts) {
    const { x, y } = tileXY(p[0], p[1], z);
    const img = tiles.get(`${Math.floor(x)}/${Math.floor(y)}`);
    if (!img) {
      m.push(NaN);
      continue;
    }
    const px = Math.min(img.width - 1, Math.floor((x % 1) * img.width));
    const py = Math.min(img.height - 1, Math.floor((y % 1) * img.height));
    const o = (py * img.width + px) * 4;
    const h = img.data[o] * 256 + img.data[o + 1] + img.data[o + 2] / 256 - 32768;
    m.push(Math.max(0, h)); // over the sea (a ferry) the tiles give the sea floor
  }
  const known = m.filter((v) => Number.isFinite(v)).length;
  if (known < count * 0.8) return null;
  // a gap left by a missing tile takes the height before it
  for (let i = 0; i < m.length; i++) if (!Number.isFinite(m[i])) m[i] = i > 0 ? m[i - 1] : (m.find((v) => Number.isFinite(v)) ?? 0);
  // smoothed over SMOOTH_M: a forest edge, a bridge or a cliff pixel is not a climb
  const half = Math.max(1, Math.round(SMOOTH_M / 2 / ((total * 1000) / (count - 1))));
  const sum = [0];
  for (const v of m) sum.push(sum[sum.length - 1] + v);
  const s = m.map((_, i) => {
    const a = Math.max(0, i - half);
    const b = Math.min(m.length, i + half + 1);
    return (sum[b] - sum[a]) / (b - a);
  });
  let climb = 0;
  let descent = 0;
  let ref = s[0];
  for (const v of s) {
    if (v - ref >= STEP_M) {
      climb += v - ref;
      ref = v;
    } else if (ref - v >= STEP_M) {
      descent += ref - v;
      ref = v;
    }
  }
  let top = 0;
  let low = 0;
  s.forEach((v, i) => {
    if (v > s[top]) top = i;
    if (v < s[low]) low = i;
  });
  // the drawn line needs no more than DRAWN points
  const every = Math.max(1, Math.ceil(s.length / DRAWN));
  const pick = s.map((_, i) => i).filter((i) => i % every === 0 || i === s.length - 1);
  return {
    km: pick.map((i) => kms[i]),
    m: pick.map((i) => Math.round(s[i])),
    climb: Math.round(climb),
    descent: Math.round(descent),
    top: { km: kms[top], m: Math.round(s[top]) },
    low: { km: kms[low], m: Math.round(s[low]) },
  };
}
