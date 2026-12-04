import { NextResponse } from 'next/server';
import { appUrl, startLogin } from '@/lib/oidc';
import { authOn, pendingCookie } from '@/lib/session';

// GET /api/auth/login?next=/app -> off to Keycloak's sign-in page.
export async function GET(req: Request) {
  const next = new URL(req.url).searchParams.get('next') ?? '/app';
  if (!authOn()) return NextResponse.redirect(`${appUrl()}/app`);
  const { url, cookie } = startLogin(next);
  const res = NextResponse.redirect(url);
  res.cookies.set(pendingCookie(cookie));
  return res;
}
