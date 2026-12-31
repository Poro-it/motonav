// A ceiling on how often one rider may do one thing. For writes that cost
// disk or database work, and for mails; planning has its own limit in nginx.
//
// Counted in the database, so several copies of the app share one count
// (otherwise each copy would let the full number through). Without a
// database, or when it does not answer, counted in this process instead.
import { hasDatabase, q } from './db';

const seen = new Map<string, { n: number; t: number }>();
let sweptAt = 0;

function inMemory(key: string, max: number, ms: number): boolean {
  const now = Date.now();
  if (seen.size > 20000) for (const [k, v] of seen) if (now - v.t > ms) seen.delete(k);
  const e = seen.get(key);
  if (!e || now - e.t > ms) {
    seen.set(key, { n: 1, t: now });
    return false;
  }
  return ++e.n > max;
}

// true: over the ceiling of `max` within `ms`
export async function tooOften(key: string, max: number, ms: number): Promise<boolean> {
  if (!hasDatabase()) return inMemory(key, max, ms);
  try {
    // a count whose window is over starts again at one
    const r = await q<{ n: number }>(
      `INSERT INTO rate_limits (key, n, since) VALUES ($1, 1, now())
       ON CONFLICT (key) DO UPDATE SET
         n = CASE WHEN rate_limits.since < now() - make_interval(secs => $2) THEN 1 ELSE rate_limits.n + 1 END,
         since = CASE WHEN rate_limits.since < now() - make_interval(secs => $2) THEN now() ELSE rate_limits.since END
       RETURNING n`,
      [key, ms / 1000],
    );
    // the longest window is a day: older counts go, about once an hour
    if (Date.now() - sweptAt > 3600_000) {
      sweptAt = Date.now();
      void q(`DELETE FROM rate_limits WHERE since < now() - interval '2 days'`).catch(() => {});
    }
    return r.rows[0].n > max;
  } catch {
    return inMemory(key, max, ms);
  }
}
