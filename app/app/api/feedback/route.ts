import { NextResponse } from 'next/server';
import { hasDatabase } from '@/lib/db';
import { sendFeedback } from '@/lib/feedback';
import { rider } from '@/lib/session';

// POST { kind: 'bug' | 'feature', text, page }: from the Feedback button.
export async function POST(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  if (!hasDatabase()) return NextResponse.json({ error: 'Feedback needs the database, which this install does not have' }, { status: 503 });
  const body = await req.json().catch(() => null);
  try {
    const out = await sendFeedback(user, body, req.headers.get('user-agent') || '');
    return 'error' in out ? NextResponse.json({ error: out.error }, { status: out.status }) : NextResponse.json(out);
  } catch {
    return NextResponse.json({ error: 'Could not save that. Try again in a minute.' }, { status: 503 });
  }
}
