import { NextResponse } from 'next/server';
import { searchAddresses } from '@/lib/addressSearch';
import { rider } from '@/lib/session';

// Addresses and named places for the search box, asked from the outside search
// by this server (lib/addressSearch.ts), so the rider's browser never talks to it.
export async function GET(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  const q = new URL(req.url).searchParams;
  const query = (q.get('q') ?? '').trim().slice(0, 120);
  if (query.length < 3) return NextResponse.json([]);
  const lat = Number(q.get('lat'));
  const lon = Number(q.get('lon'));
  const near: [number, number] | null =
    q.has('lat') && q.has('lon') && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lon, lat] : null;
  return NextResponse.json(await searchAddresses(query, near), { headers: { 'Cache-Control': 'private, max-age=600' } });
}
