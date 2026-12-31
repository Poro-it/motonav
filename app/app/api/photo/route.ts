import { NextResponse } from 'next/server';
import { placePhotos } from '@/lib/placePhoto';
import { rider } from '@/lib/session';

// GET /api/photo?lon=&lat=[&name=]  ->  up to three photos of the spot (Wikimedia
// Commons, within 500 m), nearest first; with the name of a sight or cafe, photos
// that name it come first. Pictures come through /api/photo/img.
export async function GET(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  const q = new URL(req.url).searchParams;
  const lon = Number(q.get('lon'));
  const lat = Number(q.get('lat'));
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  try {
    const photos = await placePhotos(lon, lat, (q.get('name') ?? '').slice(0, 80));
    return NextResponse.json(
      photos.map((p) => ({ ...p, thumb: undefined, src: `/api/photo/img?u=${encodeURIComponent(p.thumb)}` })),
      { headers: { 'Cache-Control': 'private, max-age=86400' } },
    );
  } catch {
    return NextResponse.json([], { status: 502 });
  }
}
