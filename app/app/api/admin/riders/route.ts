import { NextResponse } from 'next/server';
import { inviteRider, listRiders, newPassword, removeRider, validRiderId } from '@/lib/keycloakAdmin';
import { appUrl } from '@/lib/oidc';
import { authOn, rider, type User } from '@/lib/session';

// Only a rider with the admin role in Keycloak gets in.
async function admin(req: Request, change: boolean): Promise<User | NextResponse> {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  if (!authOn() || !user.admin) return NextResponse.json({ error: 'Admins only' }, { status: 403 });
  // a change must come from our own pages, not from a form on another site
  if (change && req.headers.get('origin') !== appUrl()) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  return user;
}
const fail = (e: unknown) => NextResponse.json({ error: e instanceof Error ? e.message : 'The account service is not answering' }, { status: 502 });

export async function GET(req: Request) {
  const user = await admin(req, false);
  if (user instanceof NextResponse) return user;
  try {
    return NextResponse.json({ riders: await listRiders(), me: user.sub });
  } catch (e) {
    return fail(e);
  }
}

// POST { email, name }            -> invite, answers { password } once
// POST { id, action: 'password' } -> new one-time password
export async function POST(req: Request) {
  const user = await admin(req, true);
  if (user instanceof NextResponse) return user;
  const body = await req.json().catch(() => null);
  try {
    if (body?.action === 'password') {
      if (!validRiderId(body.id)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
      const out = await newPassword(body.id);
      return NextResponse.json(out, { status: 'error' in out ? 502 : 200 });
    }
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase().slice(0, 200) : '';
    const name = typeof body?.name === 'string' ? body.name.trim().replace(/\s+/g, ' ').slice(0, 80) : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: 'That does not look like an email address' }, { status: 400 });
    const out = await inviteRider(email, name);
    return NextResponse.json(out, { status: 'error' in out ? 409 : 200 });
  } catch (e) {
    return fail(e);
  }
}

export async function DELETE(req: Request) {
  const user = await admin(req, true);
  if (user instanceof NextResponse) return user;
  const id = new URL(req.url).searchParams.get('id');
  if (!validRiderId(id)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  if (id === user.sub) return NextResponse.json({ error: 'You cannot remove your own account here' }, { status: 400 });
  try {
    const out = await removeRider(id);
    return NextResponse.json(out, { status: 'error' in out ? 502 : 200 });
  } catch (e) {
    return fail(e);
  }
}
