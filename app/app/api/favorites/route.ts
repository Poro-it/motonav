import { NextResponse } from 'next/server';
import { ironRide } from '@/lib/ironbutt';
import { isPoint, num } from '@/lib/plan';
import { rider } from '@/lib/session';
import { deleteFor, getRouteFor, listFor, savePlaceFor, saveRouteFor, validId } from '@/lib/store';
import type { SavedPlace, SavedRoute } from '@/lib/favorites';

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const MAX_POINTS = 60000;

// GET            -> places and a summary line per saved route
// GET ?route=id  -> one full saved route
export async function GET(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  const id = new URL(req.url).searchParams.get('route');
  if (id == null) return NextResponse.json(await listFor(user));
  const route = await getRouteFor(user, id);
  return route ? NextResponse.json(route) : NextResponse.json({ error: 'Not found' }, { status: 404 });
}

// POST { type: 'place' | 'route', item }
export async function POST(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }
  const item = body?.item;
  if (!item || !validId(item.id)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });

  if (body.type === 'place') {
    if (!isPoint(item.point)) return NextResponse.json({ error: 'Bad place' }, { status: 400 });
    const place: SavedPlace = { id: item.id, name: text(item.name, 60) || 'Unnamed', detail: text(item.detail, 120), point: item.point };
    const out = await savePlaceFor(user, place);
    return 'error' in out ? NextResponse.json(out, { status: 409 }) : NextResponse.json(out);
  }

  if (body.type === 'route') {
    const r = item.route;
    const coords = r?.coords;
    if (!isPoint(item.start) || !Array.isArray(coords) || coords.length < 2 || coords.length > MAX_POINTS || !coords.every(isPoint))
      return NextResponse.json({ error: 'Bad route' }, { status: 400 });
    // Rebuilt field by field, so nothing unexpected is written to disk.
    const route: SavedRoute = {
      id: item.id,
      name: text(item.name, 60) || 'Unnamed',
      savedAt: new Date().toISOString(),
      mode: item.mode === 'ab' ? 'ab' : 'round',
      start: item.start,
      end: item.end && isPoint(item.end.point) ? { name: text(item.end.name, 60), detail: text(item.end.detail, 120), point: item.end.point } : null,
      weights: {
        fast: num(item.weights?.fast, 0, 1000) ?? 0,
        scenery: num(item.weights?.scenery, 0, 1000) ?? 0,
        curvy: num(item.weights?.curvy, 0, 1000) ?? 0,
        sights: num(item.weights?.sights, 0, 1000) ?? 0,
      },
      gravel: item.gravel === true,
      targetBy: item.targetBy === 'km' ? 'km' : 'hours',
      hours: num(item.hours, 0.5, 24) ?? 4,
      km: num(item.km, 20, 2000) ?? 350,
      seed: num(item.seed, 0, 1e6) ?? 0,
      route: {
        coords,
        km: num(r.km, 0, 1e5) ?? 0,
        hours: num(r.hours, 0, 1e4) ?? 0,
        repeatedKm: num(r.repeatedKm, 0, 1e5) ?? 0,
        bbox: Array.isArray(r.bbox) && r.bbox.length === 4 && r.bbox.every((n: unknown) => typeof n === 'number') ? r.bbox : [0, 0, 0, 0],
        roads: Array.isArray(r.roads)
          ? r.roads.slice(0, 12).map((x: any) => ({ ref: text(x?.ref, 20), km: num(x?.km, 0, 1e5) ?? 0 }))
          : [],
        // Turns for navigation: each must point at a place on the line.
        steps: Array.isArray(r.steps)
          ? r.steps
              .slice(0, 5000)
              .filter((x: any) => Number.isInteger(x?.at) && x.at >= 0 && x.at < coords.length && Number.isInteger(x?.sign) && x.sign >= -98 && x.sign <= 9)
              .map((x: any) => ({
                at: x.at,
                sign: x.sign,
                name: text(x.name, 80),
                ref: text(x.ref, 20),
                ...(Number.isInteger(x.exit) && x.exit > 0 && x.exit < 20 ? { exit: x.exit } : {}),
              }))
          : [],
        ...(r.exact === true ? { exact: true } : {}),
        ...(r.imported === true || r.exact === true ? { imported: true } : {}),
        // The plan of an Iron Butt ride: receipt stops with their planned times.
        ...(ironRide(r.ironbutt?.id) && Array.isArray(r.ironbutt.receipts)
          ? {
              ironbutt: {
                id: r.ironbutt.id,
                name: ironRide(r.ironbutt.id)!.name,
                needKm: ironRide(r.ironbutt.id)!.km,
                limitH: ironRide(r.ironbutt.id)!.hours,
                countedKm: num(r.ironbutt.countedKm, 0, 1e5) ?? 0,
                rideH: num(r.ironbutt.rideH, 0, 100) ?? 0,
                stopH: num(r.ironbutt.stopH, 0, 100) ?? 0,
                spareH: num(r.ironbutt.spareH, -100, 100) ?? 0,
                receipts: r.ironbutt.receipts
                  .slice(0, 60)
                  .filter((x: any) => ['start', 'fuel', 'turn', 'finish'].includes(x?.type) && isPoint([x?.lon, x?.lat]))
                  .map((x: any) => ({ type: x.type, name: text(x.name, 80), alongKm: num(x.alongKm, 0, 1e5) ?? 0, lon: x.lon, lat: x.lat, atH: num(x.atH, 0, 100) ?? 0 })),
                warnings: Array.isArray(r.ironbutt.warnings) ? r.ironbutt.warnings.slice(0, 10).map((w: unknown) => text(w, 200)).filter(Boolean) : [],
              },
            }
          : {}),
      },
    };
    const out = await saveRouteFor(user, route);
    return 'error' in out ? NextResponse.json(out, { status: 409 }) : NextResponse.json(out);
  }
  return NextResponse.json({ error: 'Bad request' }, { status: 400 });
}

// DELETE ?type=route|place&id=...
export async function DELETE(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  const q = new URL(req.url).searchParams;
  const type = q.get('type');
  const id = q.get('id');
  if ((type !== 'route' && type !== 'place') || !validId(id)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  return NextResponse.json(await deleteFor(user, type, id));
}
