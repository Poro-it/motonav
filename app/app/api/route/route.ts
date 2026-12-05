import { NextResponse } from 'next/server';
import { planRoute } from '@/lib/plan';
import { dropPlan, planAnswer, planPatiently } from '@/lib/planJobs';
import { authOn, rider } from '@/lib/session';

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
  const allMaps = user.admin || !authOn();
  if (body?.wait !== true) {
    const outcome = await planRoute(body, allMaps);
    if ('error' in outcome) return NextResponse.json({ error: outcome.error }, { status: outcome.status });
    return NextResponse.json(outcome.route);
  }
  const { wait: _wait, ...ask } = body;
  const out = await planPatiently(`${user.id}:${allMaps}`, ask, async () => {
    const outcome = await planRoute(ask, allMaps, true);
    return 'error' in outcome ? { status: outcome.status, body: { error: outcome.error } } : { status: 200, body: outcome.route };
  });
  if ('job' in out) return NextResponse.json({ job: out.job }, { status: 202 });
  return NextResponse.json(out.body, { status: out.status });
}

export async function GET(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  const id = new URL(req.url).searchParams.get('job') ?? '';
  const found = planAnswer(`${user.id}:${user.admin || !authOn()}`, id);
  if (!found) return NextResponse.json({ error: 'That plan is gone. Ask for the ride again.' }, { status: 404 });
  if (!found.answer) return NextResponse.json({ seconds: found.seconds }, { status: 202 });
  return NextResponse.json(found.answer.body, { status: found.answer.status });
}

export async function DELETE(req: Request) {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  dropPlan(`${user.id}:${user.admin || !authOn()}`, new URL(req.url).searchParams.get('job') ?? '');
  return NextResponse.json({ ok: true });
}
