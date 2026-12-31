import { NextResponse } from 'next/server';
import { rider, serviceDown } from '@/lib/session';
import { dropRecordingFor, getRecordingFor, listRecordingsFor, saveRecordingFor, setRecordingCountedFor, validId } from '@/lib/store';

// Recorded rides: where the rider really went, with speed and height, for
// playing back. They are the rider's own and are only ever given back to
// them; what is checked here is the shape and the size.
const MAX_BYTES = 6_000_000;
const MAX_POINTS = 150000;
const STRIDE = 5; // lon, lat, seconds from the start, km/h, height in m

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const n = (v: unknown, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : 0);
const when = (v: unknown) => {
  const d = new Date(typeof v === 'string' ? v : NaN);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

// GET        -> a summary line per recorded ride, newest first
// GET ?id=   -> one whole recorded ride
export async function GET(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  const id = new URL(req.url).searchParams.get('id');
  try {
    if (id == null) return NextResponse.json({ rides: await listRecordingsFor(user) });
    const rec = await getRecordingFor(user, id);
    return rec ? NextResponse.json(rec) : NextResponse.json({ error: 'Not found' }, { status: 404 });
  } catch (e) {
    return serviceDown('rides', e);
  }
}

export async function POST(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  let raw: string;
  try {
    raw = await req.text();
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }
  if (raw.length > MAX_BYTES) return NextResponse.json({ error: 'This ride is too long to keep' }, { status: 413 });
  let b: any;
  try {
    b = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }
  const pts: unknown = b?.pts;
  const startedAt = when(b?.startedAt);
  const endedAt = when(b?.endedAt);
  if (!validId(b?.id) || !startedAt || !endedAt || !Array.isArray(pts) || pts.length < 2 * STRIDE || pts.length % STRIDE || pts.length > MAX_POINTS * STRIDE)
    return NextResponse.json({ error: 'Bad ride' }, { status: 400 });
  for (let i = 0; i < pts.length; i += STRIDE) {
    const [lon, lat, s, kmh, ele] = pts.slice(i, i + STRIDE) as number[];
    if (![lon, lat, s, kmh, ele].every((v) => typeof v === 'number' && Number.isFinite(v)) || Math.abs(lon) > 180 || Math.abs(lat) > 90 || s < 0)
      return NextResponse.json({ error: 'Bad ride' }, { status: 400 });
  }
  const out = await saveRecordingFor(user, {
    id: b.id,
    name: text(b.name, 80) || 'Ride',
    startedAt,
    endedAt,
    km: n(b.km, 0, 100000),
    seconds: n(b.seconds, 0, 1e7),
    movingS: n(b.movingS, 0, 1e7),
    maxKmh: n(b.maxKmh, 0, 400),
    avgKmh: n(b.avgKmh, 0, 400),
    // a planned route the rider marked as ridden when taking its GPX: counts in the ridden roads until unticked
    ...(b.planned === true ? { planned: true, counted: b.counted !== false } : {}),
    pts,
  }).catch((e: unknown) => e);
  if (out instanceof Error || !out || typeof out !== 'object') return serviceDown('rides', out);
  return 'error' in out ? NextResponse.json(out, { status: 409 }) : NextResponse.json(out);
}

// PATCH ?id=  { counted }  -> a planned route kept as ridden: counted in the ridden roads or not
export async function PATCH(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  let b: { counted?: unknown } | null = null;
  try {
    b = await req.json();
  } catch {
    /* checked below */
  }
  if (typeof b?.counted !== 'boolean') return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  try {
    const ok = await setRecordingCountedFor(user, new URL(req.url).searchParams.get('id') ?? '', b.counted);
    return ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'Not found' }, { status: 404 });
  } catch (e) {
    return serviceDown('rides', e);
  }
}

export async function DELETE(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  try {
    await dropRecordingFor(user, new URL(req.url).searchParams.get('id') ?? '');
    return NextResponse.json({ ok: true });
  } catch (e) {
    return serviceDown('rides', e);
  }
}
