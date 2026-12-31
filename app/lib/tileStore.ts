// Photo tiles kept on disk, so a tile is asked from the national service and
// cleared of white once, not on every view. Each source has its own folder
// ({z}/{x}/{y}.<ext>) and a size limit; past the limit, or when the disk runs
// low, nothing more is written and the tiles pass through as before.
//
// The folders sit inside user-data/sat-eu, which the backup leaves out.
import { mkdir, readdir, readFile, rename, stat, statfs, unlink, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';

export const SAT_DIR = join(process.cwd(), 'user-data', 'sat-eu');
// Below this share of free disk, nothing more is kept (the server watch mails at 80 % used).
const MIN_FREE = 0.25;
const FREE_CHECK_MS = 10 * 60_000;

export type Kept = { body: Uint8Array<ArrayBuffer>; type: string } | 'blank';

type Store = { dir: string; ext: string; maxBytes: number; used: number | null; counting: boolean; full: boolean; warned: Set<string> };
const stores = new Map<string, Store>();
let free = { at: 0, ok: true };

// `dir`: the folder; `ext`: the file ending; `maxBytes`: how much it may hold.
export function tileStore(dir: string, ext: string, maxBytes: number): Store {
  let s = stores.get(dir);
  if (!s) stores.set(dir, (s = { dir, ext, maxBytes, used: null, counting: false, full: false, warned: new Set() }));
  return s;
}

const fileOf = (s: Store, z: number, x: number, y: number) => join(s.dir, String(z), String(x), `${y}.${s.ext}`);

// The picture's type from its first bytes; an empty file is a tile with nothing on it.
function typeOf(b: Uint8Array): string | null {
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

// The kept tile, or null when there is none (or it is damaged).
export async function keptTile(s: Store, z: number, x: number, y: number): Promise<Kept | null> {
  let body: Uint8Array<ArrayBuffer>;
  try {
    body = new Uint8Array(await readFile(fileOf(s, z, x, y)));
  } catch {
    return null;
  }
  if (!body.byteLength) return 'blank';
  const type = typeOf(body);
  return type ? { body, type } : null;
}

// Logged once per kind of failure and folder, so a full disk does not fill the log.
function warn(s: Store, kind: string, text: string) {
  if (s.warned.has(kind)) return;
  s.warned.add(kind);
  console.warn(`tile cache ${s.dir}: ${text}`);
}

// What the folder holds, counted once in the background (only the {z} folders,
// so a source kept inside another's folder is not counted twice).
async function count(s: Store) {
  s.counting = true;
  let used = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    let list;
    try {
      list = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of list) {
      const p = join(dir, e.name);
      if (e.isDirectory() && depth < 2 && /^\d+$/.test(e.name)) await walk(p, depth + 1);
      else if (e.isFile() && depth === 2) used += await stat(p).then((st) => st.size, () => 0);
    }
  };
  await walk(s.dir, 0);
  s.used = (s.used ?? 0) + used; // writes made while counting were added already
  s.counting = false;
}

async function diskOk(dir: string): Promise<boolean> {
  if (Date.now() - free.at < FREE_CHECK_MS) return free.ok;
  let ok = true;
  try {
    const d = await statfs(dir);
    ok = d.bavail / d.blocks >= MIN_FREE;
  } catch {
    /* the folder is not there yet: judged on the next write */
  }
  free = { at: Date.now(), ok };
  return ok;
}

// Keeps a tile: written under a name of its own and moved into place, so two
// requests for the same tile never mix their bytes and a half-written tile is never served.
export async function keepTile(s: Store, z: number, x: number, y: number, tile: Uint8Array | 'blank'): Promise<void> {
  const body = tile === 'blank' ? new Uint8Array(0) : tile;
  if (s.used == null && !s.counting) void count(s).catch(() => (s.counting = false));
  if (s.used != null && s.used + body.byteLength > s.maxBytes) {
    if (!s.full) warn(s, 'full', `size limit of ${Math.round(s.maxBytes / 1e6)} MB reached, new tiles are no longer kept`);
    s.full = true;
    return;
  }
  const file = fileOf(s, z, x, y);
  const part = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.part`;
  try {
    await mkdir(dirname(file), { recursive: true });
    if (!(await diskOk(s.dir))) {
      warn(s, 'disk', `less than ${MIN_FREE * 100} % of the disk free, new tiles are not kept`);
      return;
    }
    await writeFile(part, body);
    await rename(part, file);
    s.used = (s.used ?? 0) + body.byteLength;
  } catch (e) {
    warn(s, (e as NodeJS.ErrnoException)?.code ?? 'write', `could not keep a tile: ${e instanceof Error ? e.message : e}`);
    await unlink(part).catch(() => {});
  }
}

// The answer for a tile: the picture, or 204 for a tile with nothing on it.
export function tileResponse(k: Kept): Response {
  if (k === 'blank') return new Response(null, { status: 204, headers: { 'Cache-Control': 'private, max-age=604800' } });
  return new Response(k.body, { headers: { 'Content-Type': k.type, 'Cache-Control': 'private, max-age=604800, immutable' } });
}

// Keeps a passed-through tile and answers with it: the photo cleared of white
// (WebP), as it came (JPEG), or 'blank'.
export async function keepAndSend(s: Store | null, z: number, x: number, y: number, tile: Uint8Array<ArrayBuffer> | 'blank', type = 'image/jpeg'): Promise<Response> {
  if (s) await keepTile(s, z, x, y, tile);
  return tileResponse(tile === 'blank' ? 'blank' : { body: tile, type: typeOf(tile) ?? type });
}
