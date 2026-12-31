import { NextResponse } from 'next/server';
import { followView } from '@/lib/group';
import { authOn } from '@/lib/session';

// What a follow link shows: one rider's latest position, and the route once.
// Public by design: the code in the link is the key, long and random, and it
// stops working when the rider switches it off or the ride ends.
//
// GET /api/follow/{code}          -> { name, ended, pos }
// GET /api/follow/{code}?route=1  -> the same with the route's line
export async function GET(req: Request, ctx: { params: Promise<{ code: string }> }) {
  if (!authOn()) return new NextResponse(null, { status: 404 });
  const { code } = await ctx.params;
  try {
    const view = await followView(code, new URL(req.url).searchParams.get('route') === '1');
    if (!view) return NextResponse.json({ error: 'This link is not valid any more' }, { status: 404 });
    return NextResponse.json(view, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: 'Try again in a minute' }, { status: 502 });
  }
}
