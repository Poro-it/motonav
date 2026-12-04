import { NextResponse, type NextRequest } from 'next/server';

// The app's page: a visitor with no session cookie goes to sign in first.
// This is only a signpost. Every API route checks the session itself
// (lib/session.ts); the page holds no data.
export function proxy(req: NextRequest) {
  const on = process.env.NODE_ENV === 'production' || (!!process.env.DATABASE_URL && process.env.AUTH_DISABLED !== '1');
  if (!on || req.cookies.has('mn_session')) return NextResponse.next();
  const base = (process.env.APP_URL || req.nextUrl.origin).replace(/\/$/, '');
  return NextResponse.redirect(`${base}/api/auth/login?next=${encodeURIComponent(req.nextUrl.pathname)}`);
}

export const config = { matcher: ['/app', '/app/:path*'] };
