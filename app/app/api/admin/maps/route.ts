import { NextResponse } from 'next/server';
import { COUNTRIES, countryLevels, LEVELS, riderCounts, setCountryLevel, type Level } from '@/lib/mapAccess';
import { logAdmin } from '@/lib/keycloakAdmin';
import { requireAdmin, serviceDown } from '@/lib/session';

// Who may use each country's map: public, early access or admins only.
// GET -> { maps: [{ country, level, view }], reach: riders each level reaches } in the order the maps were added
export async function GET(req: Request) {
  const user = await requireAdmin(req);
  if (user instanceof NextResponse) return user;
  try {
    const levels = await countryLevels();
    const reach = await riderCounts().catch(() => null);
    return NextResponse.json({ maps: COUNTRIES.map((c) => ({ country: c.name, level: levels[c.name], view: c.view })), reach });
  } catch (e) {
    return serviceDown('admin maps', e);
  }
}

// POST { country, level } -> that country is set to the level
export async function POST(req: Request) {
  const user = await requireAdmin(req, { change: true });
  if (user instanceof NextResponse) return user;
  const b = await req.json().catch(() => null);
  if (typeof b?.country !== 'string' || !LEVELS.includes(b?.level)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  try {
    if (!(await setCountryLevel(b.country, b.level as Level, user.email))) return NextResponse.json({ error: 'No such map' }, { status: 404 });
    await logAdmin(user.email, `map ${b.level}`, b.country.slice(0, 60));
  } catch {
    return NextResponse.json({ error: 'Could not save. Try again in a minute.' }, { status: 503 });
  }
  return NextResponse.json({ ok: true });
}
