import { NextResponse } from 'next/server';
import { searchPlaces } from '@/lib/places';
import { authOn, rider } from '@/lib/session';

// Town and village search from our own map data. The app shows these at
// once and adds the outside address search underneath when that answers.
export async function GET(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  const q = new URL(req.url).searchParams;
  const query = (q.get('q') ?? '').slice(0, 80);
  const lat = Number(q.get('lat'));
  const lon = Number(q.get('lon'));
  const near: [number, number] | null =
    q.has('lat') && q.has('lon') && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lon, lat] : null;
  // towns of the countries not open yet show only to admins
  return NextResponse.json(searchPlaces(query, near, 5, user.admin || !authOn()));
}
