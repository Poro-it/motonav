import { join } from 'node:path';
import { NextResponse } from 'next/server';
import { authOn, rider } from '@/lib/session';
import { keepAndSend, keptTile, SAT_DIR, tileResponse, tileStore } from '@/lib/tileStore';
import { clearWhiteEdge } from '@/lib/whiteEdge';

// Aerial photo tiles of Italy, from the national geoportal (Geoportale
// Nazionale, colour orthophotos of 2012; no fees, no access constraints). The
// service answers over plain http only, which a browser on our https site may
// not read, so the tiles pass through here. A new photo layer: admins only
// until it is opened.
//
// GET /api/sat/it/{z}/{x}/{y}  ->  one 256 px tile, web mercator: JPEG, or WebP where white was cleared

const UPSTREAM = 'http://wms.pcn.minambiente.it/ogc?map=/ms_ogc/WMS_v1.3/raster/ortofoto_colore_12.map';
// The service draws nothing when a tile covers more than about 20 km.
const MIN_ZOOM = 11;
const MAX_ZOOM = 19;
const WEST = 6.6;
const EAST = 18.6;
const SOUTH = 35.4;
const NORTH = 47.1;
const HALF = 20037508.342789244; // half the width of the web mercator world, in metres
// Tiles kept once cleared of white: the service is slow and asked once.
const STORE = tileStore(join(SAT_DIR, 'it'), 'tile', 1_000_000_000);

const lonOf = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const latOf = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

export async function GET(_req: Request, ctx: { params: Promise<{ z: string; x: string; y: string }> }) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  if (!user.admin && authOn()) return new NextResponse(null, { status: 404 }); // an install without sign-in is one person's own
  const p = await ctx.params;
  if (![p.z, p.x, p.y].every((v) => /^\d{1,7}$/.test(v))) return new NextResponse(null, { status: 400 });
  const z = +p.z;
  const x = +p.x;
  const y = +p.y;
  if (z > MAX_ZOOM || x >= 2 ** z || y >= 2 ** z) return new NextResponse(null, { status: 400 });
  if (z < MIN_ZOOM || lonOf(x + 1, z) < WEST || lonOf(x, z) > EAST || latOf(y, z) < SOUTH || latOf(y + 1, z) > NORTH) return new NextResponse(null, { status: 204 });
  const kept = await keptTile(STORE, z, x, y);
  if (kept) return tileResponse(kept);
  const side = (2 * HALF) / 2 ** z;
  const box = [x * side - HALF, HALF - (y + 1) * side, (x + 1) * side - HALF, HALF - y * side].map((v) => v.toFixed(2)).join(',');
  try {
    const res = await fetch(
      `${UPSTREAM}&SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=OI.ORTOIMMAGINI.2012.32,OI.ORTOIMMAGINI.2012.33&STYLES=&CRS=EPSG:3857&WIDTH=256&HEIGHT=256&FORMAT=image/jpeg&BBOX=${box}`,
      { signal: AbortSignal.timeout(20000) },
    );
    if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('image/')) return new NextResponse(null, { status: 502 });
    const body = await res.arrayBuffer();
    // The sea and the land beyond the border come white: that part is made see-through.
    const cut = await clearWhiteEdge(body).catch(() => null);
    return keepAndSend(STORE, z, x, y, cut === 'blank' ? 'blank' : new Uint8Array(cut ?? body));
  } catch {
    return new NextResponse(null, { status: 502 });
  }
}
