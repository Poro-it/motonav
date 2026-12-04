import { NextResponse } from 'next/server';
import { listLinks, makeLink, revokeLink, validCode } from '@/lib/invites';
import { appUrl } from '@/lib/oidc';
import { authOn, rider, type User } from '@/lib/session';

async function admin(req: Request, change: boolean): Promise<User | NextResponse> {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  if (!authOn() || !user.admin) return NextResponse.json({ error: 'Admins only' }, { status: 403 });
  if (change && req.headers.get('origin') !== appUrl()) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  return user;
}
const withUrl = (l: Awaited<ReturnType<typeof listLinks>>[number]) => ({ ...l, url: `${appUrl()}/join/${l.code}` });

export async function GET(req: Request) {
  const user = await admin(req, false);
  if (user instanceof NextResponse) return user;
  return NextResponse.json({ links: (await listLinks()).map(withUrl) });
}

// POST { label, maxUses, days } -> a new link
export async function POST(req: Request) {
  const user = await admin(req, true);
  if (user instanceof NextResponse) return user;
  const b = await req.json().catch(() => null);
  const maxUses = Math.round(Number(b?.maxUses));
  const days = Math.round(Number(b?.days));
  if (!(maxUses >= 1 && maxUses <= 500) || !(days >= 1 && days <= 365)) return NextResponse.json({ error: 'Riders: 1 to 500. Days: 1 to 365.' }, { status: 400 });
  const label = typeof b?.label === 'string' ? b.label.trim().slice(0, 60) : '';
  return NextResponse.json({ link: withUrl(await makeLink(label, maxUses, days, user.email)) });
}

// DELETE ?code= -> the link stops working; riders who joined with it stay
export async function DELETE(req: Request) {
  const user = await admin(req, true);
  if (user instanceof NextResponse) return user;
  const code = new URL(req.url).searchParams.get('code');
  if (!validCode(code)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  await revokeLink(code);
  return NextResponse.json({ ok: true });
}
