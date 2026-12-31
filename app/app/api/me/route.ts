import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { after } from 'next/server';
import { KEEP_DAYS, purgeDue, removeRider } from '@/lib/keycloakAdmin';
import { tellRider } from '@/lib/mail';
import { mayUse } from '@/lib/mapAccess';
import { appUrl } from '@/lib/oidc';
import { authOn, COOKIE, rider } from '@/lib/session';

export async function GET() {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  void purgeDue().catch(() => {}); // riders removed by an admin whose days are over
  const satDk = !!process.env.DATAFORDELER_API_KEY && (await mayUse(user, 'denmark'));
  return NextResponse.json({ email: user.email, name: user.name, signedIn: authOn(), admin: user.admin, satDk, satFi: !!process.env.NLS_API_KEY || (user.admin && !!process.env.NLS_WMS_USER && !!process.env.NLS_WMS_PASS) });
}

// DELETE -> the rider removes their own account: it is switched off and signed out now and deleted for good
// after KEEP_DAYS, the same as when an admin removes it. Until then a mail to us brings it back, so a
// phone left unlocked or a mistake costs nothing.
export async function DELETE(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  if (!authOn()) return NextResponse.json({ error: 'There are no accounts on this install' }, { status: 400 });
  // must come from our own pages, not from a form on another site
  if (req.headers.get('origin') !== appUrl()) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  // an admin goes through another admin, so the site is never left without one
  if (user.admin) return NextResponse.json({ error: 'An admin account is removed by another admin' }, { status: 400 });
  try {
    const out = await removeRider(user.sub, 'self');
    if ('error' in out) return NextResponse.json({ error: 'The account service is not answering. Try again in a minute.' }, { status: 502 });
    const to = user.email;
    if (to)
      after(() =>
        tellRider(to, 'Your MotoNav account is being removed', [
          'You asked to remove your MotoNav account. It is switched off now and you are signed out.',
          `In ${KEEP_DAYS} days the account and everything saved under it are deleted for good.`,
          '',
          'Changed your mind, or was this not you? Answer this mail or write to info@motonav.app before then and we switch it back on.',
        ]),
      );
  } catch {
    return NextResponse.json({ error: 'The account service is not answering. Try again in a minute.' }, { status: 502 });
  }
  (await cookies()).delete(COOKIE);
  return NextResponse.json({ ok: true, days: KEEP_DAYS });
}
