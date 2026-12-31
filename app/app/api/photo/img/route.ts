import { NextResponse } from 'next/server';
import { isThumb } from '@/lib/placePhoto';
import { rider } from '@/lib/session';

// GET /api/photo/img?u=<Commons thumbnail URL>  ->  the picture, passed on so
// the rider's browser does not call Wikimedia. Only Commons thumbnails.
const MAX_BYTES = 2_000_000;

export async function GET(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  const u = new URL(req.url).searchParams.get('u') ?? '';
  if (u.length > 600 || !isThumb(u)) return new NextResponse(null, { status: 400 });
  try {
    const res = await fetch(u, { headers: { 'User-Agent': 'MotoNav/1.0 (https://motonav.app)' }, redirect: 'error', signal: AbortSignal.timeout(10000) });
    const type = res.headers.get('content-type') ?? '';
    // photographs only: an SVG is a document and could carry script
    if (!res.ok || !/^image\/(jpeg|png|webp)\b/.test(type)) return new NextResponse(null, { status: 502 });
    const body = await res.arrayBuffer();
    if (body.byteLength > MAX_BYTES) return new NextResponse(null, { status: 502 });
    return new NextResponse(body, { headers: { 'Content-Type': type, 'Cache-Control': 'private, max-age=604800, immutable', 'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options': 'nosniff' } });
  } catch {
    return new NextResponse(null, { status: 502 });
  }
}
