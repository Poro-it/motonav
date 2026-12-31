import { NextResponse } from 'next/server';
import { isPoint, num } from '@/lib/plan';
import { rider, serviceDown } from '@/lib/session';
import { dropRideFor, getRideFor, saveRideFor } from '@/lib/store';

// The rider's ride in progress, kept on the account so it can be continued on
// another phone. It is the rider's own data and is only ever given back to
// them; what is checked here is its shape and its size.
const MAX_BYTES = 6_000_000;
const MAX_POINTS = 120000;

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

export async function GET() {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  try {
    const kept = await getRideFor(user);
    return kept ? NextResponse.json(kept) : NextResponse.json({ error: 'No ride kept' }, { status: 404 });
  } catch (e) {
    return serviceDown('ride', e);
  }
}

// PUT { line?, progress }: the line only when it is new or changed
export async function PUT(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  let raw: string;
  try {
    raw = await req.text();
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }
  if (raw.length > MAX_BYTES) return NextResponse.json({ error: 'Too large' }, { status: 413 });
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }
  const p = body?.progress;
  const alongKm = num(p?.alongKm, 0, 1e5);
  if (alongKm == null) return NextResponse.json({ error: 'Bad progress' }, { status: 400 });
  const progress = { savedAt: new Date().toISOString(), alongKm, usedKm: num(p.usedKm, 0, 1e5) ?? 0, test: p.test === true };

  let line: unknown = null;
  if (body.line != null) {
    const l = body.line;
    const coords = l?.route?.coords;
    if (!Array.isArray(coords) || coords.length < 2 || coords.length > MAX_POINTS || !coords.every(isPoint))
      return NextResponse.json({ error: 'Bad route' }, { status: 400 });
    if (l.choices == null || typeof l.choices !== 'object' || Array.isArray(l.choices)) return NextResponse.json({ error: 'Bad route' }, { status: 400 });
    line = { name: text(l.name, 120) || 'Ride', km: num(l.km, 0, 1e5) ?? 0, route: l.route, choices: l.choices };
  }
  try {
    const ok = await saveRideFor(user, line, progress);
    return ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'No ride kept' }, { status: 404 });
  } catch (e) {
    return serviceDown('ride', e);
  }
}

export async function DELETE() {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  try {
    await dropRideFor(user);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return serviceDown('ride', e);
  }
}
