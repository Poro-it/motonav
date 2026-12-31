import { join } from 'node:path';
import { NextResponse } from 'next/server';
import { rider } from '@/lib/session';
import { keepAndSend, keptTile, SAT_DIR, tileResponse, tileStore } from '@/lib/tileStore';
import { clearWhiteEdge } from '@/lib/whiteEdge';

// Aerial photo tiles of Finland, from the National Land Survey's open map
// image service (WMTS). The service wants an API key with every request; the
// key stays on the server (NLS_API_KEY), so the tiles pass through here.
//
//
// Without that key, a trial login of their contract service (WMS, HTTP Basic:
// NLS_WMS_USER and NLS_WMS_PASS) is used instead, for admins only: the trial
// permit is for technical testing, not for riders.
//
// GET /api/sat/fi/{z}/{x}/{y}  ->  one 256 px tile, web mercator: JPEG, or WebP where white was cleared

const UPSTREAM = 'https://avoin-karttakuva.maanmittauslaitos.fi/avoin/wmts/1.0.0/ortokuva/default/WGS84_Pseudo-Mercator';
const WMS = 'https://sopimus-karttakuva.maanmittauslaitos.fi/sopimus/service/wms';
const HALF = 20037508.342789244; // half the width of the web mercator world, m
const MAX_ZOOM = 16;
// Finland and a little around it: nothing else is asked from the service.
const WEST = 19;
const EAST = 31.7;
const SOUTH = 59.4;
const NORTH = 70.2;
// Tiles of the open service, kept once cleared of white. The trial login's are
// not kept: that permit is for testing only.
const STORE = tileStore(join(SAT_DIR, 'fi'), 'tile', 1_000_000_000);

const lonOf = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const latOf = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

export async function GET(_req: Request, ctx: { params: Promise<{ z: string; x: string; y: string }> }) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  const key = process.env.NLS_API_KEY;
  const trial = !key && user.admin && process.env.NLS_WMS_USER && process.env.NLS_WMS_PASS;
  if (!key && !trial) return new NextResponse(null, { status: 404 });
  const p = await ctx.params;
  if (![p.z, p.x, p.y].every((v) => /^\d{1,7}$/.test(v))) return new NextResponse(null, { status: 400 });
  const z = +p.z;
  const x = +p.x;
  const y = +p.y;
  if (z > MAX_ZOOM || x >= 2 ** z || y >= 2 ** z) return new NextResponse(null, { status: 400 });
  if (lonOf(x + 1, z) < WEST || lonOf(x, z) > EAST || latOf(y, z) < SOUTH || latOf(y + 1, z) > NORTH) return new NextResponse(null, { status: 204 });
  const store = key ? STORE : null;
  const kept = store && (await keptTile(store, z, x, y));
  if (kept) return tileResponse(kept);
  try {
    const size = (2 * HALF) / 2 ** z;
    const box = [-HALF + x * size, HALF - (y + 1) * size, -HALF + (x + 1) * size, HALF - y * size].join(',');
    const res = key
      ? // WMTS order: zoom, row, column
        await fetch(`${UPSTREAM}/${z}/${y}/${x}.jpg?api-key=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(15000) })
      : await fetch(`${WMS}?service=WMS&version=1.3.0&request=GetMap&layers=ortokuva&styles=&crs=EPSG:3857&bbox=${box}&width=256&height=256&format=image/jpeg`, {
          headers: { Authorization: `Basic ${Buffer.from(`${process.env.NLS_WMS_USER}:${process.env.NLS_WMS_PASS}`).toString('base64')}` },
          signal: AbortSignal.timeout(15000),
        });
    // a WMS answers an error as XML with status 200: only a picture is passed on
    if (!key && !(res.headers.get('content-type') ?? '').startsWith('image/')) return new NextResponse(null, { status: 502 });
    if (!res.ok || !res.body) return new NextResponse(null, { status: res.status === 404 ? 204 : 502 });
    const body = await res.arrayBuffer();
    // Past the border and out at sea the service paints white: that part is made see-through.
    const cut = await clearWhiteEdge(body).catch(() => null);
    return keepAndSend(store, z, x, y, cut === 'blank' ? 'blank' : new Uint8Array(cut ?? body), res.headers.get('content-type') ?? 'image/jpeg');
  } catch {
    return new NextResponse(null, { status: 502 });
  }
}
