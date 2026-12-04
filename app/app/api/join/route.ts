import { NextResponse } from 'next/server';
import { join } from '@/lib/invites';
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
  if (password.length < 10 || password.length > 200) return NextResponse.json({ error: 'Choose a password of at least 10 characters' }, { status: 400 });
  try {
    const out = await join(b?.code, email, name, password);
    return 'error' in out ? NextResponse.json({ error: out.error }, { status: out.status }) : NextResponse.json(out);
  } catch {
    return NextResponse.json({ error: 'That did not work. Try again in a minute.' }, { status: 503 });
  }
}
