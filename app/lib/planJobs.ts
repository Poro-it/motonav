// Plans that take long. A ride that searches most of the map (far, curvy,
// over a ferry) can need a minute or more: longer than a phone keeps a
// request open, and far longer than a rider should stare at a spinner. Such a
// plan goes on here after the request has answered "still planning"; the
// rider's screen asks again until it is done, and a finished plan is kept for
// a while, so coming back to it, or asking the same again, opens it at once.
//
// With a database the plans are kept in the table plan_jobs, so several
// copies of the app can run side by side: one copy works on a plan, any copy
// answers for it, and the limit on long plans counts for all of them
// together. The copy at work marks the plan every few seconds; a plan whose
// mark is old belongs to a copy that stopped (a restart), and is dropped.
// Without a database, or when it cannot be reached, the plans are kept in
// this process's memory, as before.
import { createHash } from 'node:crypto';
import { hasDatabase, q } from './db';

type Answer = { status: number; body: unknown };
// `stop` ends the planning itself: a plan nobody waits for must not keep the engine busy
type Job = { id: string; user: string; key: string; started: number; stop: AbortController; answer?: Answer; doneAt?: number };

const QUICK_MS = 8000; // an answer this fast is given straight away
const KEEP_MIN = 15; // a finished plan waits this long to be fetched
const GIVE_UP_MIN = 20;
const KEEP_MS = KEEP_MIN * 60 * 1000;
const GIVE_UP_MS = GIVE_UP_MIN * 60 * 1000;
const MAX_RUNNING = Math.max(1, Number(process.env.PLAN_MAX_RUNNING) || 6); // on the whole server
const MAX_KEPT = 40;
const BEAT_MS = 3000;
const DEAD_S = 20; // no mark for this long: the copy working on the plan is gone

const g = globalThis as unknown as { __motonavPlanJobs?: Map<string, Job> };
const jobs = (g.__motonavPlanJobs ??= new Map<string, Job>()); // every plan (no database), or the ones this copy works on

const BUSY: Answer = { status: 429, body: { error: 'Many long rides are being planned right now. Try again in a minute.' } };
const newId = (user: string, key: string) => createHash('sha256').update(`${user}:${key}:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 24);

function sweep() {
  const now = Date.now();
  for (const [id, j] of jobs)
    if (j.doneAt ? now - j.doneAt > KEEP_MS : now - j.started > GIVE_UP_MS) {
      j.stop.abort();
      jobs.delete(id);
    }
  const done = [...jobs.values()].filter((j) => j.doneAt).sort((a, b) => a.doneAt! - b.doneAt!);
  for (const j of done.slice(0, Math.max(0, done.length - MAX_KEPT))) jobs.delete(j.id);
}

// The database, when there is one and it answers; else null and memory is used.
async function shared<T>(fn: () => Promise<T>): Promise<T | null> {
  if (!hasDatabase()) return null;
  try {
    return await fn();
  } catch {
    return null;
  }
}

const sweepShared = () =>
  q(
    `DELETE FROM plan_jobs WHERE (done IS NOT NULL AND done < now() - make_interval(mins => $1))
        OR started < now() - make_interval(mins => $2)
        OR (done IS NULL AND beat < now() - make_interval(secs => $3))`,
    [KEEP_MIN, GIVE_UP_MIN, DEAD_S],
  );

// Old plans go on a clock too, not only when somebody next starts a long plan:
// the privacy page promises a finished plan is gone after KEEP_MIN minutes.
// Safe from several copies at once (a plain DELETE).
const clock = globalThis as unknown as { mnPlanSweep?: ReturnType<typeof setInterval> };
export function armPlanSweep() {
  if (clock.mnPlanSweep || !hasDatabase()) return;
  clock.mnPlanSweep = setInterval(() => void sweepShared().catch(() => {}), 60_000);
  clock.mnPlanSweep.unref?.();
}

// Runs `plan`, or joins the same plan already under way for this rider.
// Gives the answer when it comes quickly, else the job to ask about.
export async function planPatiently(user: string, body: unknown, plan: (left: AbortSignal) => Promise<Answer>): Promise<Answer | { job: string }> {
  const key = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const known = await shared(async () => {
    await sweepShared();
    const same = (await q<{ id: string; status: number | null; answer: unknown; done: Date | null }>(`SELECT id, status, answer, done FROM plan_jobs WHERE rider = $1 AND key = $2 ORDER BY started DESC LIMIT 1`, [user, key])).rows[0];
    if (same) return same.done ? ({ status: same.status ?? 500, body: same.answer } as Answer) : { job: same.id };
    const running = (await q<{ n: number }>(`SELECT count(*)::int AS n FROM plan_jobs WHERE done IS NULL`)).rows[0].n;
    return running >= MAX_RUNNING ? BUSY : 'new';
  });
  if (known && known !== 'new') return known;
  const useDb = known === 'new';
  if (!useDb) {
    sweep();
    const same = [...jobs.values()].find((j) => j.user === user && j.key === key);
    if (same?.answer) return same.answer;
    if (same) return { job: same.id };
    const running = [...jobs.values()].filter((j) => !j.answer);
    if (running.length >= MAX_RUNNING) return BUSY;
    // one long plan per rider: a new one replaces the old
    for (const j of running)
      if (j.user === user) {
        j.stop.abort();
        jobs.delete(j.id);
      }
  }
  const mine: Job = { id: newId(user, key), user, key, started: Date.now(), stop: new AbortController() };
  let beat: ReturnType<typeof setInterval> | null = null;
  const run = plan(mine.stop.signal)
    .catch((): Answer => ({ status: 500, body: { error: 'The plan failed' } }))
    .then(async (answer) => {
      mine.answer = answer;
      mine.doneAt = Date.now();
      if (beat) clearInterval(beat);
      if (useDb && jobs.has(mine.id)) {
        // a stopped plan has no row any more, and then nothing is written
        await shared(() => q(`UPDATE plan_jobs SET status = $2, answer = $3, done = now() WHERE id = $1`, [mine.id, answer.status, JSON.stringify(answer.body)]));
        jobs.delete(mine.id);
      }
      return answer;
    });
  const quick = await Promise.race([run, new Promise<null>((r) => setTimeout(() => r(null), QUICK_MS))]);
  if (quick) return quick; // quick plans are not kept
  jobs.set(mine.id, mine);
  if (useDb) {
    const kept = await shared(async () => {
      // one long plan per rider: a new one replaces the old (its row goes, and the copy working on it stops)
      await q(`DELETE FROM plan_jobs WHERE rider = $1 AND done IS NULL`, [user]);
      await q(`INSERT INTO plan_jobs (id, rider, key, started) VALUES ($1, $2, $3, to_timestamp($4 / 1000.0))`, [mine.id, user, key, mine.started]);
      return true;
    });
    const write = (a: Answer) => shared(() => q(`UPDATE plan_jobs SET status = $2, answer = $3, done = now() WHERE id = $1`, [mine.id, a.status, JSON.stringify(a.body)]));
    if (kept && mine.answer) {
      await write(mine.answer); // it finished while the row was being made
      jobs.delete(mine.id);
    } else if (kept) {
      // "still at it"; when the row is gone the rider gave up or asked for another ride
      beat = setInterval(async () => {
        const there = await shared(() => q(`UPDATE plan_jobs SET beat = now() WHERE id = $1 AND done IS NULL`, [mine.id]));
        if (there && !there.rowCount && !mine.answer) {
          mine.stop.abort();
          jobs.delete(mine.id);
          if (beat) clearInterval(beat);
        }
      }, BEAT_MS);
    }
    // not kept: the database went away meanwhile, and the plan stays in this copy's memory
  }
  return { job: mine.id };
}

// The answer of a job, null while it is still planning, undefined when there
// is no such job for this rider (never started, dropped, or given up).
export async function planAnswer(user: string, id: string): Promise<{ answer: Answer | null; seconds: number } | undefined> {
  sweep();
  const j = jobs.get(id);
  if (j && j.user === user && (j.answer || !hasDatabase())) return { answer: j.answer ?? null, seconds: Math.round((Date.now() - j.started) / 1000) };
  const row = await shared(async () => (await q<{ status: number | null; answer: unknown; done: Date | null; seconds: number }>(`SELECT status, answer, done, extract(epoch FROM now() - started)::int AS seconds FROM plan_jobs WHERE id = $1 AND rider = $2`, [id, user])).rows[0] ?? null);
  if (row) return { answer: row.done ? { status: row.status ?? 500, body: row.answer } : null, seconds: row.seconds };
  if (!j || j.user !== user) return undefined;
  return { answer: j.answer ?? null, seconds: Math.round((Date.now() - j.started) / 1000) };
}

export async function dropPlan(user: string, id: string) {
  await shared(() => q(`DELETE FROM plan_jobs WHERE id = $1 AND rider = $2 AND done IS NULL`, [id, user]));
  const j = jobs.get(id);
  if (j && j.user === user && !j.answer) {
    j.stop.abort();
    jobs.delete(id);
  }
}
