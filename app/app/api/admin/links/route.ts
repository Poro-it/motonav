import { NextResponse } from 'next/server';
import { dropWaiting, listLinks, listWaiting, makeLink, revokeLink, validCode } from '@/lib/invites';
import { logAdmin } from '@/lib/keycloakAdmin';
import { appUrl } from '@/lib/oidc';
import { requireAdmin, serviceDown } from '@/lib/session';

const withUrl = (l: Awaited<ReturnType<typeof listLinks>>[number]) => ({ ...l, url: `${appUrl()}/join/${l.code}` });

export async function GET(req: Request) {
  const user = await requireAdmin(req);
  if (user instanceof NextResponse) return user;
  try {
    return NextResponse.json({ links: (await listLinks()).map(withUrl), waiting: await listWaiting() });
  } catch (e) {
    return serviceDown('admin links', e);
  }
}

// POST { label, maxUses, days } -> a new link
export async function POST(req: Request) {
  const user = await requireAdmin(req, { change: true });
  if (user instanceof NextResponse) return user;
  const b = await req.json().catch(() => null);
  const maxUses = Math.round(Number(b?.maxUses));
  const days = Math.round(Number(b?.days));
  if (!(maxUses >= 1 && maxUses <= 500) || !(days >= 1 && days <= 365)) return NextResponse.json({ error: 'Riders: 1 to 500. Days: 1 to 365.' }, { status: 400 });
  const label = typeof b?.label === 'string' ? b.label.trim().slice(0, 60) : '';
  try {
    const link = await makeLink(label, maxUses, days, user.email);
    await logAdmin(user.email, `invite link made, ${maxUses} riders, ${days} days`, label);
    return NextResponse.json({ link: withUrl(link) });
  } catch (e) {
    return serviceDown('admin links', e);
  }
}

// DELETE ?code= -> the link stops working; riders who joined with it stay
export async function DELETE(req: Request) {
  const user = await requireAdmin(req, { change: true });
  if (user instanceof NextResponse) return user;
  // ?wait=<email> -> that address comes off the waiting list
  const wait = new URL(req.url).searchParams.get('wait');
  const code = new URL(req.url).searchParams.get('code');
  try {
    if (wait) {
      if (!(await dropWaiting(wait.slice(0, 200)))) return NextResponse.json({ error: 'Not on the list' }, { status: 404 });
      await logAdmin(user.email, 'taken off the waiting list'); // the address is not written down: it has just left the list
      return NextResponse.json({ ok: true });
    }
    if (!validCode(code)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
    await revokeLink(code);
    await logAdmin(user.email, 'invite link stopped'); // the code is not written down: it is the key to the link
    return NextResponse.json({ ok: true });
  } catch (e) {
    return serviceDown('admin links', e);
  }
}
