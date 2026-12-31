import { NextResponse } from 'next/server';
import { rider } from '@/lib/session';
import { forecast, hourAt, pastRain } from '@/lib/weather';

// POST { points: [lon, lat, minutes from the start][], leave: ISO time }
//   -> { rain: number|null[][], wind, gust, temp, prob }
// `rain[s][p]` is mm per hour at point p when leaving `s` hours later than
// asked (s = 0..LATER), so the app can say "leave two hours later and it is
// dry" without asking again. The other lists are for leaving as asked.
// null: no forecast for that place and hour.
const MAX_POINTS = 48;
const LATER = 8;
const MAX_MIN = 9 * 24 * 60;

export async function POST(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  let body: { points?: unknown; leave?: unknown; past?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }
  const leave = Date.parse(typeof body.leave === 'string' ? body.leave : '');
  const pts = body.points;
  if (Number.isNaN(leave) || !Array.isArray(pts) || !pts.length || pts.length > MAX_POINTS) {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }
  const points: [number, number, number][] = [];
  for (const p of pts) {
    if (!Array.isArray(p) || p.length !== 3 || !p.every((v) => typeof v === 'number' && Number.isFinite(v))) {
      return NextResponse.json({ error: 'Bad request' }, { status: 400 });
    }
    const [lon, lat, min] = p as number[];
    if (Math.abs(lon) > 180 || Math.abs(lat) > 90 || min < 0 || min > MAX_MIN) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
    points.push([lon, lat, min]);
  }
  // a ride that left long ago has no forecast; a little in the past is "now"
  const from = Math.max(leave, Date.now() - 3600000);
  // `past: true` also asks how much rain fell in the last seven days (a planned route asks, a ride under way does not)
  const [all, fallen] = await Promise.all([
    Promise.all(points.map(([lon, lat]) => forecast(lon, lat))),
    body.past === true ? pastRain(points.map(([lon, lat]) => [lon, lat])).catch(() => null) : null,
  ]);
  if (all.every((h) => !h)) return NextResponse.json({ error: 'No forecast right now.' }, { status: 503 });
  const round = (v: number | null | undefined, d = 1) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);
  const rain: (number | null)[][] = [];
  for (let s = 0; s <= LATER; s++) {
    rain.push(points.map(([, , min], i) => round(all[i] ? hourAt(all[i]!, from + (s * 60 + min) * 60000)?.mm : null, 2)));
  }
  const now = points.map(([, , min], i) => (all[i] ? hourAt(all[i]!, from + min * 60000) : null));
  return NextResponse.json(
    { rain, wind: now.map((h) => round(h?.wind)), gust: now.map((h) => round(h?.gust)), temp: now.map((h) => round(h?.temp)), prob: now.map((h) => round(h?.prob, 0)), ...(fallen ? { past7: fallen.mm, pastPending: fallen.pending } : {}) },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
