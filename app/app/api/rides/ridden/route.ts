import { NextResponse } from 'next/server';
import { rider, serviceDown } from '@/lib/session';
import { riddenFor } from '@/lib/riddenCache';

// The rider's own ridden roads, worked out from their recorded rides.
// GET            -> totals and new road per ride
// GET ?lines=1   -> the same plus the roads as lines, each with how many rides passed it (n)
// Only ever the rider's own rides. Kept in memory until their rides change (lib/riddenCache.ts).
export async function GET(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  const lines = new URL(req.url).searchParams.get('lines') === '1';
  try {
    const { features, ...totals } = await riddenFor(user);
    return NextResponse.json(lines ? { ...totals, type: 'FeatureCollection', features } : totals, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (e) {
    return serviceDown('ridden', e);
  }
}
