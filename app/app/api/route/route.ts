import { NextResponse } from 'next/server';
import { planRoute } from '@/lib/plan';
import { rider } from '@/lib/session';

export async function POST(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }
  const outcome = await planRoute(body);
  if ('error' in outcome) return NextResponse.json({ error: outcome.error }, { status: outcome.status });
  return NextResponse.json(outcome.route);
}
