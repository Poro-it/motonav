import { createHash } from 'node:crypto';
import { after, NextResponse } from 'next/server';
import { addSiteWaiting, addWaiting, join } from '@/lib/invites';
import { tooOften } from '@/lib/limit';
import { tellOwner, tellRider } from '@/lib/mail';
import { appUrl } from '@/lib/oidc';
import { authOn } from '@/lib/session';

// POST { code, email, name, password }: a visitor with an invite link makes their account.
// Public by design: the code is the key. nginx limits how often one address may try.
export async function POST(req: Request) {
  if (!authOn()) return NextResponse.json({ error: 'This install has no accounts' }, { status: 404 });
  if (req.headers.get('origin') !== appUrl()) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const b = await req.json().catch(() => null);
  const email = typeof b?.email === 'string' ? b.email.trim().toLowerCase().slice(0, 200) : '';
  const name = typeof b?.name === 'string' ? b.name.trim().replace(/\s+/g, ' ').slice(0, 80) : '';
  const password = typeof b?.password === 'string' ? b.password : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: 'That does not look like an email address' }, { status: 400 });
  // { wait: true, site: true, email, name }: the form on the landing page, no link needed
  if (b?.wait === true && b?.site === true) {
    if (typeof b?.website === 'string' && b.website) return NextResponse.json({ ok: true }); // the hidden field only a bot fills in
    const ip = req.headers.get('x-real-ip') || (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'local';
    // counted per address, kept as a scrambled code (2 days, lib/limit.ts), not the address itself
    if (await tooOften(`wait:${createHash('sha256').update(ip).digest('hex').slice(0, 16)}`, 5, 60 * 60_000)) return NextResponse.json({ error: 'Too many tries. Wait a while and try again.' }, { status: 429 });
    try {
      const out = await addSiteWaiting(email, name);
      if ('error' in out) return NextResponse.json({ error: out.error }, { status: out.status });
      // a notice for the first hundred; after that the Bikers tab shows them
      if (out.fresh && out.fromSite <= 100) after(() => tellOwner(`Waiting list: ${email}`, ['Someone asked for a place with the form on the website.', '', `Email: ${email}`, `Name: ${name || 'not given'}`, '', `Invite them on the Bikers tab: ${appUrl()}/app/admin`]));
      return NextResponse.json({ ok: true });
    } catch {
      return NextResponse.json({ error: 'That did not work. Try again in a minute.' }, { status: 502 });
    }
  }
  // { wait: true, code, email, name }: the link has run out, the visitor asks for the next place
  if (b?.wait === true) {
    try {
      const out = await addWaiting(b?.code, email, name);
      if ('error' in out) return NextResponse.json({ error: out.error }, { status: out.status });
      // a notice for the first twenty on a link; after that the Bikers tab shows them
      if (out.fresh && out.onLink <= 20) after(() => tellOwner(`Waiting list: ${email}`, ['Someone opened an invite link that had run out and asked for a place.', '', `Email: ${email}`, `Name: ${name || 'not given'}`, `Invite link: ${out.link || 'no name'}`, '', `Invite them on the Bikers tab: ${appUrl()}/app/admin`]));
      return NextResponse.json({ ok: true });
    } catch {
      return NextResponse.json({ error: 'That did not work. Try again in a minute.' }, { status: 502 });
    }
  }
  if (password.length < 10 || password.length > 200) return NextResponse.json({ error: 'Choose a password of at least 10 characters' }, { status: 400 });
  try {
    const out = await join(b?.code, email, name, password);
    if ('error' in out) return NextResponse.json({ error: out.error }, { status: out.status });
    // The address has an account already. The form answers as it does for a new one, and the
    // holder of the address is told by mail: the form never says which addresses ride here.
    if ('exists' in out) {
      after(() =>
        tellRider(email, 'You already have a MotoNav account', [
          'Someone, probably you, just tried to make a MotoNav account with this address.',
          'There is one already, so nothing was changed and the password typed in the form was not kept.',
          '',
          `Sign in: ${appUrl()}/app`,
          'If the password is gone, choose "Forgot password?" on the sign-in page.',
          '',
          'If this was not you, there is nothing you need to do.',
        ]),
      );
      return NextResponse.json({ ok: true });
    }
    // The owner hears of every new rider. Sent after the answer, so a slow mail server holds nobody up.
    // Only what is needed to know who joined by which link: no guessed country, language or device.
    const link = out.link;
    after(() =>
      tellOwner(`New rider: ${email}${link?.label ? ` (${link.label})` : ''}`, [
        'A new rider made an account on MotoNav.',
        '',
        `Email: ${email}`,
        `Name: ${name || 'not given'}`,
        link
          ? `Invite link: ${link.label || 'no name'}; ${link.used} of ${link.maxUses} places used`
          : 'Invite link: not found',
        `Time: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`,
      ]),
    );
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: 'That did not work. Try again in a minute.' }, { status: 503 });
  }
}
