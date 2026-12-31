import { NextResponse } from 'next/server';
import { riderLevel } from '@/lib/mapAccess';
import { planRoute } from '@/lib/plan';
import { dropPlan, planAnswer, planPatiently } from '@/lib/planJobs';
import { rider } from '@/lib/session';
import { riddenLines } from '@/lib/riddenCache';

// POST            -> the planned route
// POST { wait }   -> the same, but a plan that takes long answers 202 { job }
//                    and goes on planning; ask for it with GET ?job=
// GET ?job=id     -> the route when it is done, 202 { seconds } until then
// DELETE ?job=id  -> the rider gave up waiting
export async function POST(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }
  // Maps that are on the server but not open yet: admins only. An install
  // without sign-in is the owner's own.
  const level = riderLevel(user);
  // "Avoid roads I have ridden" (on trial, admins only): loops prefer roads the rider has not ridden.
  // Read here, from the rider's own recordings; the request only says yes.
  let ridden: [number, number][][] = [];
  if (body?.shun?.ridden === true && level === 'admin' && body?.mode === 'round') {
    try {
      ridden = await riddenLines(user);
    } catch (e) {
      console.error('ridden roads left out of this plan:', e instanceof Error ? e.message : e);
    }
  }
  if (body?.wait !== true) {
    // req.signal fires when the rider's request is gone: closed, replaced or timed out
    const outcome = await planRoute(body, level, false, req.signal, ridden);
    if ('error' in outcome) return NextResponse.json({ error: outcome.error }, { status: outcome.status });
    return NextResponse.json(outcome.route);
  }
  const { wait: _wait, ...ask } = body;
  const out = await planPatiently(`${user.id}:${level}`, ask, async (left) => {
    const outcome = await planRoute(ask, level, true, left, ridden);
    return 'error' in outcome ? { status: outcome.status, body: { error: outcome.error } } : { status: 200, body: outcome.route };
  });
  if ('job' in out) return NextResponse.json({ job: out.job }, { status: 202 });
  return NextResponse.json(out.body, { status: out.status });
}

export async function GET(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  const id = new URL(req.url).searchParams.get('job') ?? '';
  const found = await planAnswer(`${user.id}:${riderLevel(user)}`, id);
  if (!found) return NextResponse.json({ error: 'That plan is gone. Ask for the ride again.' }, { status: 404 });
  if (!found.answer) return NextResponse.json({ seconds: found.seconds }, { status: 202 });
  return NextResponse.json(found.answer.body, { status: found.answer.status });
}

export async function DELETE(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  await dropPlan(`${user.id}:${riderLevel(user)}`, new URL(req.url).searchParams.get('job') ?? '');
  return NextResponse.json({ ok: true });
}
