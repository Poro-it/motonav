import { join } from 'node:path';
import { NextResponse } from 'next/server';
import { mayUse } from '@/lib/mapAccess';
import { rider } from '@/lib/session';
import { keepAndSend, keptTile, SAT_DIR, tileResponse, tileStore } from '@/lib/tileStore';
import { clearWhiteEdge } from '@/lib/whiteEdge';

// Aerial photo tiles of Denmark, from Datafordeleren (GeoDanmark spring
// orthophotos, CC BY 4.0). The service wants an API key with every request;
// the key stays on the server (DATAFORDELER_API_KEY), so the tiles pass
// through here. Riders get them when they may use the map of Denmark.
//
// GET /api/sat/dk/{z}/{x}/{y}  ->  one 256 px tile, web mercator: JPEG, or WebP where white was cleared

const UPSTREAM = 'https://wmts.datafordeler.dk/GeoDanmarkOrto/orto_foraar_webm/1.0.0/WMTS';
const MAX_ZOOM = 20;
// Denmark with Bornholm: nothing else is asked from the service.
const WEST = 8;
const EAST = 15.3;
const SOUTH = 54.5;
const NORTH = 57.8;
// Outside its photos the service answers a plain white tile of under 1 kB;
// that would paint over the neighbours, so it is left out.
const BLANK_BYTES = 1000;
// Tiles kept once cleared of white, so the service is asked once.
const STORE = tileStore(join(SAT_DIR, 'dk'), 'tile', 1_000_000_000);

const lonOf = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const latOf = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

export async function GET(_req: Request, ctx: { params: Promise<{ z: string; x: string; y: string }> }) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  const key = process.env.DATAFORDELER_API_KEY;
  if (!key || !(await mayUse(user, 'denmark'))) return new NextResponse(null, { status: 404 });
  const p = await ctx.params;
  if (![p.z, p.x, p.y].every((v) => /^\d{1,7}$/.test(v))) return new NextResponse(null, { status: 400 });
  const z = +p.z;
  const x = +p.x;
  const y = +p.y;
  if (z > MAX_ZOOM || x >= 2 ** z || y >= 2 ** z) return new NextResponse(null, { status: 400 });
  if (lonOf(x + 1, z) < WEST || lonOf(x, z) > EAST || latOf(y, z) < SOUTH || latOf(y + 1, z) > NORTH) return new NextResponse(null, { status: 204 });
  const kept = await keptTile(STORE, z, x, y);
  if (kept) return tileResponse(kept);
  try {
    const res = await fetch(
      `${UPSTREAM}?apikey=${encodeURIComponent(key)}&SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=orto_foraar_webm&STYLE=default&FORMAT=image/jpeg&TILEMATRIXSET=DFD_GoogleMapsCompatible&TILEMATRIX=${z}&TILEROW=${y}&TILECOL=${x}`,
      { signal: AbortSignal.timeout(15000) },
    );
    if (!res.ok) return new NextResponse(null, { status: res.status === 404 ? 204 : 502 });
    if (!(res.headers.get('content-type') ?? '').startsWith('image/')) return new NextResponse(null, { status: 502 });
    const body = await res.arrayBuffer();
    if (body.byteLength < BLANK_BYTES) return keepAndSend(STORE, z, x, y, 'blank');
    // At the coast part of a tile is white: that part is made see-through.
    const cut = await clearWhiteEdge(body).catch(() => null);
    return keepAndSend(STORE, z, x, y, cut === 'blank' ? 'blank' : new Uint8Array(cut ?? body));
  } catch {
    return new NextResponse(null, { status: 502 });
  }
}
