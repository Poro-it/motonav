import { NextResponse } from 'next/server';
import QRCode from 'qrcode';
import { answerAsk, askByEmail, asksFor, friendCode, friendsOf, groupOpen, pairByCode, unfriend, validId } from '@/lib/group';
import { appUrl } from '@/lib/oidc';
import { authOn, rider, type User } from '@/lib/session';

// A rider's friends: the list, the QR code that makes a new one, asking by email.
async function who(req: Request, change: boolean): Promise<User | NextResponse> {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  if (!authOn() || !groupOpen(user)) return NextResponse.json({ error: 'Not open yet' }, { status: 404 });
  // a change must come from our own pages, not from a form on another site
  if (change && req.headers.get('origin') !== appUrl()) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  return user;
}
const fail = () => NextResponse.json({ error: 'That did not work. Try again in a minute.' }, { status: 502 });

export async function GET(req: Request) {
  const user = await who(req, false);
  if (user instanceof NextResponse) return user;
  try {
    return NextResponse.json({ friends: await friendsOf(user.id), asks: await asksFor(user.id) });
  } catch {
    return fail();
  }
}

// POST { action: 'code' }               -> { url, qr }: my QR, good for ten minutes
// POST { action: 'pair', code }         -> { name }: I scanned a friend's QR
// POST { action: 'email', email }       -> ask the rider with that address
// POST { action: 'answer', id, yes }    -> answer an ask
export async function POST(req: Request) {
  const user = await who(req, true);
  if (user instanceof NextResponse) return user;
  const b = await req.json().catch(() => null);
  try {
    if (b?.action === 'code') {
      const url = `${appUrl()}/app?friend=${await friendCode(user.id)}`;
      return NextResponse.json({ url, qr: await QRCode.toDataURL(url, { margin: 2, width: 480, errorCorrectionLevel: 'M' }) });
    }
    if (b?.action === 'pair') {
      const out = await pairByCode(user.id, b.code);
      return NextResponse.json(out, { status: 'error' in out ? 400 : 200 });
    }
    if (b?.action === 'email') {
      const email = typeof b.email === 'string' ? b.email.trim().toLowerCase().slice(0, 200) : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: 'That does not look like an email address' }, { status: 400 });
      await askByEmail(user.id, email);
      return NextResponse.json({ ok: true });
    }
    if (b?.action === 'answer' && validId(b.id) && typeof b.yes === 'boolean') {
      await answerAsk(user.id, b.id, b.yes);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  } catch {
    return fail();
  }
}

// DELETE ?id= -> no longer friends
export async function DELETE(req: Request) {
  const user = await who(req, true);
  if (user instanceof NextResponse) return user;
  const id = new URL(req.url).searchParams.get('id');
  if (!validId(id)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  try {
    await unfriend(user.id, id);
    return NextResponse.json({ ok: true });
  } catch {
    return fail();
  }
}
