import { NextResponse } from 'next/server';
import { answerRide, askMore, followOff, followOn, groupOpen, groupState, leaveRide, removeFromRide, rideRoute, setPos, startRide, validId } from '@/lib/group';
import { appUrl } from '@/lib/oidc';
import { authOn, rider, type User } from '@/lib/session';

// The group ride a rider is in: who is in it and where they are.
async function who(req: Request, change: boolean): Promise<User | NextResponse> {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  if (!authOn() || !groupOpen(user)) return NextResponse.json({ error: 'Not open yet' }, { status: 404 });
  if (change && req.headers.get('origin') !== appUrl()) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  return user;
}
const fail = () => NextResponse.json({ error: 'That did not work. Try again in a minute.' }, { status: 502 });
const ids = (v: unknown) => (Array.isArray(v) ? v.filter(validId).slice(0, 40) : []);
const num = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);

// GET          -> { ride, asks }
// GET ?route=1 -> { route }: the route the leader shared
export async function GET(req: Request) {
  const user = await who(req, false);
  if (user instanceof NextResponse) return user;
  try {
    if (new URL(req.url).searchParams.get('route')) return NextResponse.json({ route: await rideRoute(user.id) });
    return NextResponse.json(await groupState(user.id));
  } catch {
    return fail();
  }
}

// POST { action: 'start', friends, route? }      -> a new ride, those friends are asked
// POST { action: 'ask', friends }                -> more friends asked (leader)
// POST { action: 'answer', ride, yes }           -> join or decline
// POST { action: 'leave' }                       -> leave; the leader leaving ends the ride
// POST { action: 'pos', lon, lat, heading?, speed? } -> my position; answers { ride, asks }
export async function POST(req: Request) {
  const user = await who(req, true);
  if (user instanceof NextResponse) return user;
  const b = await req.json().catch(() => null);
  try {
    if (b?.action === 'pos') {
      const lon = num(b.lon, -180, 180);
      const lat = num(b.lat, -90, 90);
      if (lon == null || lat == null) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
      return NextResponse.json(await setPos(user.id, lon, lat, num(b.heading, 0, 360), num(b.speed, 0, 150)));
    }
    if (b?.action === 'start') {
      const out = await startRide(user.id, ids(b.friends), b.route ?? null, b.solo === true);
      return NextResponse.json(out, { status: 'error' in out ? 400 : 200 });
    }
    if (b?.action === 'ask') {
      await askMore(user.id, ids(b.friends));
      return NextResponse.json({ ok: true });
    }
    if (b?.action === 'answer' && validId(b.ride) && typeof b.yes === 'boolean') {
      const out = await answerRide(user.id, b.ride, b.yes);
      return NextResponse.json(out, { status: 'error' in out ? 400 : 200 });
    }
    // { action: 'follow', on } -> my follow link for this ride: made (answers { url }) or switched off
    if (b?.action === 'follow' && typeof b.on === 'boolean') {
      if (!b.on) {
        await followOff(user.id);
        return NextResponse.json({ ok: true });
      }
      const code = await followOn(user.id);
      return code ? NextResponse.json({ url: `${appUrl()}/follow/${code}` }) : NextResponse.json({ error: 'Start a ride first' }, { status: 400 });
    }
    // { action: 'remove', id } -> the leader takes that rider out of the ride
    if (b?.action === 'remove' && validId(b.id)) {
      return (await removeFromRide(user.id, b.id)) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'That rider is not in a ride you lead' }, { status: 400 });
    }
    if (b?.action === 'leave') {
      await leaveRide(user.id);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  } catch {
    return fail();
  }
}
