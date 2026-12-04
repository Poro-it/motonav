import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { appUrl, finishLogin, openPending } from '@/lib/oidc';
import { openSession, PENDING } from '@/lib/session';
import { adoptFiles } from '@/lib/store';

// Keycloak sends the rider back here with a one-time code.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const jar = await cookies();
  const pending = openPending(jar.get(PENDING)?.value);
  jar.delete({ name: PENDING, path: '/api/auth' });
  const code = url.searchParams.get('code');
  const fail = (why: string) => NextResponse.redirect(`${appUrl()}/?signin=${why}`);
  if (!pending || !code || url.searchParams.get('state') !== pending.state) return fail('expired');
  try {
    const { claims, idToken, roles } = await finishLogin(pending, code);
    const userId = await openSession(claims, idToken, roles);
    await adoptFiles(userId).catch((e) => console.error('could not move the old saved list:', e instanceof Error ? e.message : e));
  } catch (e) {
    console.error('sign-in failed:', e instanceof Error ? e.message : e);
    return fail('failed');
  }
  return NextResponse.redirect(`${appUrl()}${pending.next}`);
}
