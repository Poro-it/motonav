import { NextResponse } from 'next/server';

// Where browsers report what the Content-Security-Policy would have blocked (next.config.mjs).
// The policy is on trial: nothing is blocked yet, and these lines in the server's log say what
// would break if it were. A few lines an hour at most; nothing about the rider is kept.
let n = 0;
let hour = 0;
const short = (v: unknown) => (typeof v === 'string' ? v.replace(/[\r\n]+/g, ' ').replace(/\?.*/, '').slice(0, 160) : '');

export async function POST(req: Request) {
  const done = new NextResponse(null, { status: 204 });
  const h = Math.floor(Date.now() / 3600_000);
  if (h !== hour) [hour, n] = [h, 0];
  if (++n > 40) return done;
  try {
    const text = (await req.text()).slice(0, 8000);
    const body = JSON.parse(text);
    const r = body?.['csp-report'] ?? (Array.isArray(body) ? body[0]?.body : body) ?? {};
    console.warn('csp:', short(r['violated-directive'] ?? r.effectiveDirective), short(r['blocked-uri'] ?? r.blockedURL), 'on', short(r['document-uri'] ?? r.documentURL));
  } catch {
    /* not a report */
  }
  return done;
}
