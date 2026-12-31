import { NextResponse } from 'next/server';
import { clear, crashOpen, crashState, raiseNow, setContact, suspect } from '@/lib/crash';
import { authOn, rider, type User } from '@/lib/session';

// Crash alert: the phone reports a suspected fall, the rider's answer, and who to tell.
// (The origin of every change is checked in proxy.ts.)
async function who(): Promise<User | NextResponse> {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  if (!authOn() || !crashOpen(user)) return NextResponse.json({ error: 'Not open yet' }, { status: 404 });
  return user;
}
const fail = () => NextResponse.json({ error: 'That did not work. Try again in a minute.' }, { status: 502 });
const num = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);

// GET -> { contact, pending, raised }
export async function GET() {
  const user = await who();
  if (user instanceof NextResponse) return user;
  try {
    return NextResponse.json(await crashState(user.id), { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return fail();
  }
}

// POST { action: 'suspect', lon, lat } -> a hard impact was felt; the alarm goes out in 90 s unless cleared
// POST { action: 'ok' }                -> the rider is fine
// POST { action: 'raise' }             -> the phone's countdown ran out: alarm now
// POST { action: 'contact', email }    -> who to tell ('' removes them)
export async function POST(req: Request) {
  const user = await who();
  if (user instanceof NextResponse) return user;
  const b = await req.json().catch(() => null);
  try {
    if (b?.action === 'suspect') {
      const lon = num(b.lon, -180, 180);
      const lat = num(b.lat, -90, 90);
      if (lon == null || lat == null) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
      await suspect(user.id, lon, lat);
      return NextResponse.json({ ok: true });
    }
    if (b?.action === 'ok') {
      await clear(user.id);
      return NextResponse.json({ ok: true });
    }
    if (b?.action === 'raise') {
      await raiseNow(user.id);
      return NextResponse.json({ ok: true });
    }
    if (b?.action === 'contact' && typeof b.email === 'string') {
      const out = await setContact(user, b.email);
      return NextResponse.json(out, { status: 'error' in out ? 400 : 200 });
    }
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  } catch {
    return fail();
  }
}
