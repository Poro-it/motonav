import { NextResponse, type NextRequest } from 'next/server';

const on = () => process.env.NODE_ENV === 'production' || (!!process.env.DATABASE_URL && process.env.AUTH_DISABLED !== '1');

// Routes that are called from outside a MotoNav page on purpose and check the caller themselves:
// the visit counter (takes no cookie) and the MCP endpoint (takes a token, not the cookie).
const OWN_CHECK = ['/api/v', '/api/mcp', '/api/csp'];

// Two jobs.
//
// The app's page: a visitor with no session cookie goes to sign in first.
// This is only a signpost. Every API route checks the session itself
// (lib/session.ts); the page holds no data.
//
// The API: anything that changes something must come from one of our own
// pages. The session cookie is SameSite=Lax, which already stops other sites;
// this also stops a page on a neighbouring address (the sign-in host, a
// future subdomain) from writing as the rider.
export function proxy(req: NextRequest) {
  if (!on()) return NextResponse.next();
  const path = req.nextUrl.pathname;
  const base = (process.env.APP_URL || req.nextUrl.origin).replace(/\/$/, '');

  if (path.startsWith('/api/')) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || OWN_CHECK.some((p) => path === p || path.startsWith(`${p}/`))) return NextResponse.next();
    const origin = req.headers.get('origin');
    const site = req.headers.get('sec-fetch-site');
    // A browser always says where a write comes from. A caller that says nothing is not a
    // browser and carries no rider's cookie by accident, so it is left to the route's own check.
    const foreign = origin ? origin !== base : site ? site !== 'same-origin' && site !== 'none' : false;
    if (foreign) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    return NextResponse.next();
  }

  if (req.cookies.has('mn_session')) return NextResponse.next();
  return NextResponse.redirect(`${base}/api/auth/login?next=${encodeURIComponent(req.nextUrl.pathname)}`);
}

export const config = { matcher: ['/app', '/app/:path*', '/api/:path*'] };
