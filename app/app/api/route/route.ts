import { NextResponse } from 'next/server';
import { planRoute } from '@/lib/plan';
import { authOn, rider } from '@/lib/session';

export async function POST(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }
  // Maps that are on the server but not open yet: admins only. An install
  // without sign-in is the owner's own.
  const outcome = await planRoute(body, user.admin || !authOn());
  if ('error' in outcome) return NextResponse.json({ error: outcome.error }, { status: outcome.status });
  return NextResponse.json(outcome.route);
}
