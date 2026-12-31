import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextResponse } from 'next/server';

// GET /api/version -> { id }: which build of the app this server runs. An open
// app asks now and then, and tells the rider when an upgrade has come.
let id = '';
try {
  id = readFileSync(join(process.cwd(), '.next', 'BUILD_ID'), 'utf8').trim();
} catch {
  /* development: no build, no notices */
}
export const dynamic = 'force-dynamic';
export function GET() {
  return NextResponse.json({ id }, { headers: { 'Cache-Control': 'no-store' } });
}
