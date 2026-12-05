// Plans that take long. A ride that searches most of the map (far, curvy,
// over a ferry) can need a minute or more: longer than a phone keeps a
// request open, and far longer than a rider should stare at a spinner. Such a
// plan goes on here after the request has answered "still planning"; the
// rider's screen asks again until it is done, and a finished plan is kept for
// a while, so coming back to it, or asking the same again, opens it at once.
// In memory: a restart of the app drops the plans in flight.
import { createHash } from 'node:crypto';

type Answer = { status: number; body: unknown };
type Job = { id: string; user: string; key: string; started: number; answer?: Answer; doneAt?: number };

const QUICK_MS = 8000; // an answer this fast is given straight away
const KEEP_MS = 15 * 60 * 1000; // a finished plan waits this long to be fetched
const GIVE_UP_MS = 20 * 60 * 1000;
const MAX_RUNNING = 6; // on the whole server
const MAX_KEPT = 40;

const g = globalThis as unknown as { __motonavPlanJobs?: Map<string, Job> };
const jobs = (g.__motonavPlanJobs ??= new Map<string, Job>());

function sweep() {
  const now = Date.now();
  for (const [id, j] of jobs) if (j.doneAt ? now - j.doneAt > KEEP_MS : now - j.started > GIVE_UP_MS) jobs.delete(id);
  const done = [...jobs.values()].filter((j) => j.doneAt).sort((a, b) => a.doneAt! - b.doneAt!);
  for (const j of done.slice(0, Math.max(0, done.length - MAX_KEPT))) jobs.delete(j.id);
}

// Runs `plan`, or joins the same plan already under way for this rider.
// Gives the answer when it comes quickly, else the job to ask about.
export async function planPatiently(user: string, body: unknown, plan: () => Promise<Answer>): Promise<Answer | { job: string }> {
  sweep();
  const key = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  let job = [...jobs.values()].find((j) => j.user === user && j.key === key);
  if (job?.answer) return job.answer;
  if (!job) {
    const running = [...jobs.values()].filter((j) => !j.answer);
    if (running.length >= MAX_RUNNING) return { status: 429, body: { error: 'Many long rides are being planned right now. Try again in a minute.' } };
    // one long plan per rider: a new one replaces the old
    for (const j of running) if (j.user === user) jobs.delete(j.id);
    const mine: Job = { id: createHash('sha256').update(`${user}:${key}:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 24), user, key, started: Date.now() };
    job = mine;
    const run = plan()
      .catch((): Answer => ({ status: 500, body: { error: 'The plan failed' } }))
      .then((answer) => {
        mine.answer = answer;
        mine.doneAt = Date.now();
        return answer;
      });
    const quick = await Promise.race([run, new Promise<null>((r) => setTimeout(() => r(null), QUICK_MS))]);
    if (quick) {
      jobs.delete(mine.id); // quick plans are not kept
      return quick;
    }
    jobs.set(mine.id, mine);
  }
  return { job: job.id };
}

// The answer of a job, null while it is still planning, undefined when there
// is no such job for this rider (never started, dropped, or given up).
export function planAnswer(user: string, id: string): { answer: Answer | null; seconds: number } | undefined {
  sweep();
  const j = jobs.get(id);
  if (!j || j.user !== user) return undefined;
  return { answer: j.answer ?? null, seconds: Math.round((Date.now() - j.started) / 1000) };
}

export function dropPlan(user: string, id: string) {
  const j = jobs.get(id);
  if (j && j.user === user && !j.answer) jobs.delete(id);
}
