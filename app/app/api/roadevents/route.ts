import { NextResponse } from 'next/server';
import { roadEvents } from '@/lib/roadEvents';
import { riderLevel } from '@/lib/mapAccess';
import { rider } from '@/lib/session';

// GET ?bbox=west,south,east,north -> the road works, closures, accidents and hazards the road
// authorities report inside that box, with the sources to credit. On trial: admins only.
export async function GET(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  if (riderLevel(user) !== 'admin') return NextResponse.json({ error: 'Not open yet' }, { status: 404 });
  const box = (new URL(req.url).searchParams.get('bbox') ?? '').split(',').map(Number);
  if (box.length !== 4 || !box.every(Number.isFinite) || box[0] >= box[2] || box[1] >= box[3]) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  // a whole continent on screen is too much to draw: the app asks again when zoomed in
  if (box[2] - box[0] > 30 || box[3] - box[1] > 20) return NextResponse.json({ events: [], sources: [], zoomIn: true });
  try {
    const out = await roadEvents(box as [number, number, number, number], 1500);
    return NextResponse.json(out, { headers: { 'Cache-Control': 'private, max-age=60' } });
  } catch {
    return NextResponse.json({ error: 'Road reports are not answering' }, { status: 502 });
  }
}
