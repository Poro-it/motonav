import { after, NextResponse } from 'next/server';
import { inviteRider, isRemoved, KEEP_DAYS, listRiders, logAdmin, newPassword, purgeDue, purgeRider, removeRider, restoreRider, setRiderLevel, validRiderId } from '@/lib/keycloakAdmin';
import { dropWaiting } from '@/lib/invites';
import { tellRider } from '@/lib/mail';
import { requireAdmin } from '@/lib/session';

// What went wrong goes to the server's log; the screen gets one plain line, never the raw error.
const fail = (e: unknown) => {
  console.error('admin riders:', e instanceof Error ? e.message : e);
  return NextResponse.json({ error: 'The account service is not answering. Try again in a minute.' }, { status: 502 });
};

export async function GET(req: Request) {
  const user = await requireAdmin(req);
  if (user instanceof NextResponse) return user;
  try {
    await purgeDue().catch(() => {});
    return NextResponse.json({ riders: await listRiders(), me: user.sub });
  } catch (e) {
    return fail(e);
  }
}

// POST { email, name }            -> invite, answers { password } once
// POST { id, action: 'password' } -> new one-time password
// POST { id, action: 'level', level } -> public | early | admin for that rider
// POST { id, action: 'restore' }  -> a removed rider is brought back
export async function POST(req: Request) {
  const user = await requireAdmin(req, { change: true });
  if (user instanceof NextResponse) return user;
  const body = await req.json().catch(() => null);
  try {
    if (body?.action === 'password') {
      if (!validRiderId(body.id)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
      const out = await newPassword(body.id);
      if (!('error' in out)) await logAdmin(user.email, 'new password', body.id);
      return NextResponse.json(out, { status: 'error' in out ? 502 : 200 });
    }
    if (body?.action === 'restore') {
      if (!validRiderId(body.id)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
      const out = await restoreRider(body.id);
      if (!('error' in out)) await logAdmin(user.email, 'brought back', body.id);
      return NextResponse.json(out, { status: 'error' in out ? 502 : 200 });
    }
    if (body?.action === 'level') {
      if (!validRiderId(body.id) || !['public', 'early', 'admin'].includes(body.level)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
      if (body.id === user.sub) return NextResponse.json({ error: 'You cannot change your own level here' }, { status: 400 });
      const out = await setRiderLevel(body.id, body.level, user.email);
      if (!('error' in out)) await logAdmin(user.email, `level ${body.level}`, body.id);
      return NextResponse.json(out, { status: 'error' in out ? 502 : 200 });
    }
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase().slice(0, 200) : '';
    const name = typeof body?.name === 'string' ? body.name.trim().replace(/\s+/g, ' ').slice(0, 80) : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: 'That does not look like an email address' }, { status: 400 });
    const out = await inviteRider(email, name);
    if (!('error' in out)) await dropWaiting(email).catch(() => {}); // invited: off the waiting list
    if (!('error' in out)) await logAdmin(user.email, 'invited', email);
    return NextResponse.json(out, { status: 'error' in out ? 409 : 200 });
  } catch (e) {
    return fail(e);
  }
}

export async function DELETE(req: Request) {
  const user = await requireAdmin(req, { change: true });
  if (user instanceof NextResponse) return user;
  const id = new URL(req.url).searchParams.get('id');
  if (!validRiderId(id)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  if (id === user.sub) return NextResponse.json({ error: 'You cannot remove your own account here' }, { status: 400 });
  try {
    // ?now=1: a rider already removed is deleted for good without waiting out the days
    const now = new URL(req.url).searchParams.get('now') === '1';
    // deleting for good is only for a rider already on hold: the first press can always be undone
    if (now && !(await isRemoved(id))) return NextResponse.json({ error: 'Remove the rider first; deleting for good comes after that' }, { status: 409 });
    const out = now ? await purgeRider(id) : await removeRider(id, user.email);
    if ('error' in out) return NextResponse.json(out, { status: 502 });
    await logAdmin(user.email, now ? 'deleted for good' : 'removed', id);
    // Removed (not yet deleted): the rider is told what happens, when, and how to object, as when they remove it themselves.
    const to = now ? '' : ((out as { email?: string }).email ?? '');
    if (to) {
      const day = new Date(Date.now() + KEEP_DAYS * 86400_000).toISOString().slice(0, 10);
      after(() =>
        tellRider(to, 'Your MotoNav account has been removed', [
          'An administrator of MotoNav removed your account. It is switched off now and you are signed out.',
          `On ${day} (in ${KEEP_DAYS} days) the account and everything saved under it are deleted for good.`,
          '',
          'If you think this is a mistake or want to object, answer this mail or write to info@motonav.app before then and we look at it again.',
        ]),
      );
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    return fail(e);
  }
}
