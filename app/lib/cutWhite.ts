// Browser side of lib/whiteFill.ts, for photo tiles the browser reads
// straight from a survey's own server. A source whose tile address starts
// with cutwhite:// instead of https:// gets its border white cleared.
import { addProtocol } from 'maplibre-gl';
import { balanceFor, balancePixels, surveyOf } from './photoBalance';
import { clearWhite } from './whiteFill';

export const CUT_WHITE = 'cutwhite';
let added = false;

// The photos a zoomed-out tile is put together from, kept as they came (a few
// tens of kB each), so zooming in and out again does not ask the surveys for
// them again. Oldest dropped first past either limit.
const LEAF_COUNT = 400;
const LEAF_BYTES = 24_000_000;
const leaves = new Map<string, Blob | null>();
let leafBytes = 0;
function keepLeaf(url: string, blob: Blob | null) {
  const old = leaves.get(url);
  if (old) leafBytes -= old.size;
  leaves.delete(url);
  leaves.set(url, blob);
  leafBytes += blob?.size ?? 0;
  while (leaves.size > LEAF_COUNT || leafBytes > LEAF_BYTES) {
    const [first, b] = leaves.entries().next().value!;
    leaves.delete(first);
    leafBytes -= b?.size ?? 0;
  }
}
// One photo of a survey, kept or fetched; null for a tile with nothing on it (204).
async function leaf(url: string, signal: AbortSignal, keep: boolean): Promise<Blob | null> {
  if (leaves.has(url)) {
    const hit = leaves.get(url)!;
    keepLeaf(url, hit); // used now: to the back of the line
    return hit;
  }
  const res = await fetch(url, { signal });
  if (res.status === 204) {
    if (keep) keepLeaf(url, null);
    return null;
  }
  if (!res.ok) throw new Error(`Tile fetch error: ${res.status}`);
  const blob = await res.blob();
  if (keep) keepLeaf(url, blob);
  return blob;
}

// One tile of a survey's own server, with its border white cleared. `keep`:
// the photo is kept for the zoomed-out tiles (see `leaves`).
async function cutTile(address: string, signal: AbortSignal, keep = false): Promise<ImageBitmap> {
  let url = `https://${address.slice(CUT_WHITE.length + 3)}`;
  // `#z={z}` at the end: the tile's zoom, for the colour balance (lib/photoBalance.ts)
  const zoom = /#z=(\d+)$/.exec(url);
  if (zoom) url = url.slice(0, zoom.index);
  const line = balanceFor(surveyOf(url), zoom ? +zoom[1] : 13);
  // A WMS that draws nothing when asked for too wide a view (Belgium's, below
  // zoom 7): `&cw_z={z}&cw_min=7` at the end of its address makes a wider
  // tile be asked as a larger picture, which is then drawn small.
  const far = /&cw_z=(\d+)&cw_min=(\d+)$/.exec(url);
  if (far) {
    url = url.slice(0, far.index);
    const side = Math.min(2048, 256 * 2 ** Math.max(0, +far[2] - +far[1]));
    if (side > 256) url = url.replace('WIDTH=256&HEIGHT=256', `WIDTH=${side}&HEIGHT=${side}`);
  }
  const blob = await leaf(url, signal, keep);
  if (!blob) return empty();
  const photo = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = Math.min(photo.width, 256);
  canvas.height = Math.min(photo.height, 256);
  const pen = canvas.getContext('2d', { willReadFrequently: true });
  if (!pen) return photo;
  const small = canvas.width !== photo.width;
  pen.drawImage(photo, 0, 0, canvas.width, canvas.height);
  const pixels = pen.getImageData(0, 0, canvas.width, canvas.height);
  const did = clearWhite(pixels.data, canvas.width, canvas.height);
  if (!did && !small && !line) return photo;
  photo.close();
  if (did === 'blank') pen.clearRect(0, 0, canvas.width, canvas.height);
  else if (did || line) {
    if (line) balancePixels(pixels.data, line);
    pen.putImageData(pixels, 0, 0);
  }
  return createImageBitmap(canvas);
}

// Zoomed out, a survey's own small-scale tiles look poor: white lakes and
// bays that do not reach the tile's edge stay white. `shrunk()` makes a source
// that never asks for them: below zoom `base` a tile is put together from the
// four tiles one zoom closer, down to `base`, where the photos are good. So a
// whole country is drawn from its zoom-`base` tiles, however far out the map is.
export const SHRINK = 'shrink';
const HALF = 20037508.342789244;
const lonOf = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const latOf = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
// `tiles`: the survey's address with {z} {x} {y} ({-y} for a TMS, {bbox-epsg-3857} for a WMS). `bounds`: west, south, east, north.
export const shrunk = (tiles: string, bounds: [number, number, number, number], base = 7) => `${SHRINK}://{z}/{x}/{y}/${base}/${bounds.join(',')}/${encodeURIComponent(tiles)}`;

function fill(tiles: string, z: number, x: number, y: number) {
  const size = (2 * HALF) / 2 ** z;
  const box = [x * size - HALF, HALF - (y + 1) * size, (x + 1) * size - HALF, HALF - y * size].join(',');
  return tiles
    .replaceAll('{z}', String(z))
    .replaceAll('{x}', String(x))
    .replaceAll('{-y}', String(2 ** z - 1 - y))
    .replaceAll('{y}', String(y))
    .replaceAll('{bbox-epsg-3857}', box);
}

// The put-together tiles of the last zoom steps, so a pinch out and back in
// does not build them again. A bitmap is 256 kB of memory, so only a few are
// kept. Handed out as copies: the map may close what it is given.
const BUILT_COUNT = 48;
const built = new Map<string, ImageBitmap | null>();
function keepBuilt(key: string, tile: ImageBitmap | null) {
  built.delete(key);
  built.set(key, tile);
  while (built.size > BUILT_COUNT) {
    const [first, old] = built.entries().next().value!;
    built.delete(first);
    old?.close();
  }
}

async function shrunkTile(tiles: string, base: number, b: number[], z: number, x: number, y: number, signal: AbortSignal): Promise<ImageBitmap | null> {
  // nobody waits for it any more (the map moved on): nothing more is asked
  signal.throwIfAborted();
  if (lonOf(x + 1, z) < b[0] || lonOf(x, z) > b[2] || latOf(y, z) < b[1] || latOf(y + 1, z) > b[3]) return null;
  if (z >= base) {
    const url = fill(tiles, z, x, y);
    if (url.startsWith(`${CUT_WHITE}://`)) return cutTile(url, signal, true);
    const blob = await leaf(url, signal, true);
    return blob && createImageBitmap(blob);
  }
  const key = `${z}/${x}/${y} ${tiles}`;
  if (built.has(key)) {
    const hit = built.get(key)!;
    keepBuilt(key, hit);
    return hit && createImageBitmap(hit);
  }
  // a quarter that fails is left empty: the rest of the tile is still worth showing,
  // but such a tile is not kept, so the next look tries the missing quarter again
  let failed = false;
  const parts = await Promise.all(
    [0, 1, 2, 3].map((i) =>
      shrunkTile(tiles, base, b, z + 1, x * 2 + (i % 2), y * 2 + (i >> 1), signal).catch(() => {
        failed = true;
        return null;
      }),
    ),
  );
  if (signal.aborted) {
    parts.forEach((p) => p?.close());
    signal.throwIfAborted();
  }
  if (parts.every((p) => !p)) {
    if (!failed) keepBuilt(key, null);
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const pen = canvas.getContext('2d');
  if (!pen) return null;
  parts.forEach((p, i) => {
    if (!p) return;
    pen.drawImage(p, (i % 2) * 128, (i >> 1) * 128, 128, 128);
    p.close();
  });
  const tile = await createImageBitmap(canvas);
  if (failed) return tile;
  keepBuilt(key, tile);
  return createImageBitmap(tile);
}

const empty = () => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  return createImageBitmap(canvas);
};

export function addCutWhite() {
  if (added) return;
  added = true;
  addProtocol(CUT_WHITE, async (params, abort) => ({ data: await cutTile(params.url, abort.signal) }));
  addProtocol(SHRINK, async (params, abort) => {
    const m = /^shrink:\/\/(\d+)\/(\d+)\/(\d+)\/(\d+)\/([-\d.,]+)\/(.+)$/.exec(params.url);
    if (!m) throw new Error('Bad tile address');
    const tile = await shrunkTile(decodeURIComponent(m[6]), +m[4], m[5].split(',').map(Number), +m[1], +m[2], +m[3], abort.signal);
    return { data: tile ?? (await empty()) };
  });
}
