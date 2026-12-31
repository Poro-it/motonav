import { NextResponse } from 'next/server';
import { hasDatabase } from '@/lib/db';
import { cleanHit, isBot, record } from '@/lib/sitestats';

// Visit statistics from our own pages (components/Beacon.tsx). Open to anyone, so: only from our own address,
// small, a cap per address a minute (in memory: a lost count is harmless), bots dropped. It always answers 204
// and never says why a hit was not kept.
const g = globalThis as unknown as { __hits?: Map<string, { n: number; t: number }> };
const seen = (g.__hits ??= new Map());
function tooMany(ip: string) {
  const now = Date.now();
  if (seen.size > 20_000) for (const [k, v] of seen) if (now - v.t > 60_000) seen.delete(k);
  const e = seen.get(ip);
  if (!e || now - e.t > 60_000) {
    seen.set(ip, { n: 1, t: now });
    return false;
  }
  return ++e.n > 120;
}

export async function POST(req: Request) {
  const done = new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  if (!hasDatabase() || process.env.SITE_STATS === 'off') return done;
  // our own address from the settings where there is one: a forwarded-host header is whatever the sender wrote
  let host = '';
  try {
    host = process.env.APP_URL ? new URL(process.env.APP_URL).hostname : '';
  } catch {
    /* a bad setting: fall back to the request */
  }
  host ||= (req.headers.get('host') || '').split(':')[0];
  let from = '';
  try {
    from = new URL(req.headers.get('origin') || '').hostname;
  } catch {
    /* no origin */
  }
  const ua = req.headers.get('user-agent') || '';
  const ip = req.headers.get('x-real-ip') || (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'local';
  if (!from || from !== host || isBot(ua)) return done;
  if (Number(req.headers.get('content-length') || 0) > 2000 || tooMany(ip)) return done;
  try {
    const h = cleanHit(JSON.parse(await req.text()));
    if (h) await record(h, ip, ua, host);
  } catch (e) {
    console.error('site stats:', e instanceof Error ? e.message : e);
  }
  return done;
}
