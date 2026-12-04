import { NextResponse } from 'next/server';
import { rider } from '@/lib/session';

// Aerial photo tiles of Finland, from the National Land Survey's open map
// image service (WMTS). The service wants an API key with every request; the
// key stays on the server (NLS_API_KEY), so the tiles pass through here.
//
// GET /api/sat/fi/{z}/{x}/{y}  ->  one 256 px JPEG tile, web mercator

const UPSTREAM = 'https://avoin-karttakuva.maanmittauslaitos.fi/avoin/wmts/1.0.0/ortokuva/default/WGS84_Pseudo-Mercator';
const MAX_ZOOM = 16;
// Finland and a little around it: nothing else is asked from the service.
const WEST = 19;
const EAST = 31.7;
const SOUTH = 59.4;
const NORTH = 70.2;

const lonOf = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const latOf = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

export async function GET(_req: Request, ctx: { params: Promise<{ z: string; x: string; y: string }> }) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  const key = process.env.NLS_API_KEY;
  if (!key) return new NextResponse(null, { status: 404 });
  const p = await ctx.params;
  if (![p.z, p.x, p.y].every((v) => /^\d{1,7}$/.test(v))) return new NextResponse(null, { status: 400 });
  const z = +p.z;
  const x = +p.x;
  const y = +p.y;
  if (z > MAX_ZOOM || x >= 2 ** z || y >= 2 ** z) return new NextResponse(null, { status: 400 });
  if (lonOf(x + 1, z) < WEST || lonOf(x, z) > EAST || latOf(y, z) < SOUTH || latOf(y + 1, z) > NORTH) return new NextResponse(null, { status: 204 });
  try {
    // WMTS order: zoom, row, column
    const res = await fetch(`${UPSTREAM}/${z}/${y}/${x}.jpg?api-key=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok || !res.body) return new NextResponse(null, { status: res.status === 404 ? 204 : 502 });
    return new NextResponse(res.body, {
      headers: { 'Content-Type': res.headers.get('content-type') ?? 'image/jpeg', 'Cache-Control': 'private, max-age=604800, immutable' },
    });
  } catch {
    return new NextResponse(null, { status: 502 });
  }
}
