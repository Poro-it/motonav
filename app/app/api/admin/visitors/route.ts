import { NextResponse } from 'next/server';
import { report } from '@/lib/sitestats';
import { requireAdmin } from '@/lib/session';

// GET ?days=7|30|90 -> the visitor report, for admins.
export async function GET(req: Request) {
  const user = await requireAdmin(req);
  if (user instanceof NextResponse) return user;
  const d = Number(new URL(req.url).searchParams.get('days'));
  try {
    return NextResponse.json(await report([1, 7, 30, 90, 365].includes(d) ? d : 30));
  } catch {
    return NextResponse.json({ error: 'The database is not answering' }, { status: 503 });
  }
}
