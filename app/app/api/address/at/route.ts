import { NextResponse } from 'next/server';
import { addressAt } from '@/lib/addressSearch';
import { rider } from '@/lib/session';

// The address of a point tapped on the map, asked from the outside search by this
// server (lib/addressSearch.ts), so the rider's browser never talks to it.
export async function GET(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  const q = new URL(req.url).searchParams;
  const lat = Number(q.get('lat'));
  const lon = Number(q.get('lon'));
  if (!q.has('lat') || !q.has('lon') || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return NextResponse.json({ error: 'lat and lon needed' }, { status: 400 });
  return NextResponse.json(await addressAt(lon, lat), { headers: { 'Cache-Control': 'private, max-age=600' } });
}
