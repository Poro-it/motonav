import { NextResponse } from 'next/server';
import { hasDatabase, q } from '@/lib/db';

export const dynamic = 'force-dynamic';

// GET -> 200 when the app, its database and the routing engine all answer; 503 with the part
// that does not. For a watcher outside the server (and for the deploy script). It says nothing
// about riders and costs one tiny query and one tiny request, so it is open to anyone.
const ENGINE = (process.env.GRAPHHOPPER_URL ?? 'http://localhost:8989').split(',')[0].trim().replace(/\/$/, '');

export async function GET() {
  const [db, engine] = await Promise.all([
    hasDatabase()
      ? q('SELECT 1').then(
          () => true,
          () => false,
        )
      : Promise.resolve(true),
    fetch(`${ENGINE}/health`, { signal: AbortSignal.timeout(4000) }).then(
      (r) => r.ok,
      () => false,
    ),
  ]);
  const ok = db && engine;
  return NextResponse.json({ ok, database: db, routing: engine }, { status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
}
