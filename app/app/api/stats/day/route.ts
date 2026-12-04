import { NextResponse } from 'next/server';
import { readerToken } from '@/lib/feedback';
import { dayReport } from '@/lib/sitestats';

// GET ?day=YYYY-MM-DD (Tallinn) -> that day's visitors against the day before, for the vault's daily Sites report.
// Read with the nightly runs' reader token (FEEDBACK_TOKEN), which can read and change nothing else.
export async function GET(req: Request) {
  if (!readerToken(req)) return NextResponse.json({ error: 'Not allowed' }, { status: 401 });
  const day = new URL(req.url).searchParams.get('day') || '';
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || isNaN(Date.parse(day))) return NextResponse.json({ error: 'day=YYYY-MM-DD' }, { status: 400 });
  try {
    return NextResponse.json(await dayReport(day));
  } catch {
    return NextResponse.json({ error: 'The database is not answering' }, { status: 503 });
  }
}
