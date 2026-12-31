import { NextResponse } from 'next/server';
import sharp from 'sharp';
import { balanceFor } from '@/lib/photoBalance';
import { rider } from '@/lib/session';
import { keepTile, keptTile, SAT_DIR, tileStore } from '@/lib/tileStore';

// The overview picture under the national aerial photos: Sentinel-2 cloudless
// 2016 by EOX (CC BY 4.0, from Copernicus Sentinel data), 10 m a pixel. It
// fills the zoomed-out view and the countries that have no photos of their own.
// Each tile is asked from EOX once and then kept here, so their service is not
// leaned on and ours does not wait for it. On trial: admins only.
//
// GET /api/sat/eu/{z}/{x}/{y}  ->  one 256 px JPEG tile, web mercator

const UPSTREAM = 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/GoogleMapsCompatible';
const MAX_ZOOM = 11; // the map stretches it above that
// Europe with a margin: nothing else is asked or kept.
const WEST = -25;
const EAST = 45;
const SOUTH = 34;
const NORTH = 72;
// All of Europe to zoom 11 is some 210,000 tiles; what is kept stops at this.
const STORE = tileStore(SAT_DIR, 'jpg', 2_000_000_000);
const HEAD = { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=2592000, immutable' };

// The overview is darker and more blue-green than the national photos: the
// tile goes out colour balanced to match them (lib/photoBalance.ts).
async function balanced(body: Uint8Array<ArrayBuffer>, z: number): Promise<Uint8Array<ArrayBuffer>> {
  const line = balanceFor('eu', z);
  if (!line) return body;
  try {
    const out = await sharp(body).removeAlpha().linear([line[0], line[2], line[4]], [line[1], line[3], line[5]]).jpeg({ quality: 82 }).toBuffer();
    return new Uint8Array(out);
  } catch {
    return body;
  }
}

const lonOf =(x: number, z: number) => (x / 2 ** z) * 360 - 180;
const latOf = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

export async function GET(_req: Request, ctx: { params: Promise<{ z: string; x: string; y: string }> }) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  if (!user.admin) return new NextResponse(null, { status: 404 });
  const p = await ctx.params;
  if (![p.z, p.x, p.y].every((v) => /^\d{1,5}$/.test(v))) return new NextResponse(null, { status: 400 });
  const z = +p.z;
  const x = +p.x;
  const y = +p.y;
  if (z > MAX_ZOOM || x >= 2 ** z || y >= 2 ** z) return new NextResponse(null, { status: 400 });
  if (lonOf(x + 1, z) < WEST || lonOf(x, z) > EAST || latOf(y, z) < SOUTH || latOf(y + 1, z) > NORTH) return new NextResponse(null, { status: 204 });
  const kept = await keptTile(STORE, z, x, y);
  if (kept && kept !== 'blank') return new NextResponse(await balanced(kept.body, z), { headers: HEAD });
  try {
    const res = await fetch(`${UPSTREAM}/${z}/${y}/${x}.jpg`, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'motonav-overview/1.0' } });
    if (!res.ok) return new NextResponse(null, { status: res.status === 404 ? 204 : 502 });
    if (!(res.headers.get('content-type') ?? '').startsWith('image/')) return new NextResponse(null, { status: 502 });
    const body = new Uint8Array(await res.arrayBuffer());
    if (body.byteLength > 2_000_000) return new NextResponse(null, { status: 502 });
    await keepTile(STORE, z, x, y, body); // kept as it came; the balance is put on as it goes out
    return new NextResponse(await balanced(body, z), { headers: HEAD });
  } catch {
    return new NextResponse(null, { status: 502 });
  }
}
