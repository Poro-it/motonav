// Bugs and wishes from riders: the Feedback button writes them here, the admin
// screen and the nightly vault run read them. Same idea as in Burohub.
import { timingSafeEqual } from 'node:crypto';
import { q } from './db';
import type { User } from './session';
import { parseUA } from './sitestats';

export type Feedback = { id: string; at: string; kind: 'bug' | 'feature'; text: string; from: string; page: string; browser: string; status: 'new' | 'doing' | 'done' | 'closed' };
const STATUSES = ['new', 'doing', 'done', 'closed'];
const PER_DAY = 20; // per rider: enough for an eager tester, not for a flood

export async function sendFeedback(u: User, raw: unknown, browser: string): Promise<{ ok: true } | { error: string; status: number }> {
  const body = (raw && typeof raw === 'object' ? raw : {}) as { kind?: unknown; text?: unknown; page?: unknown };
  const kind = body?.kind === 'feature' ? 'feature' : body?.kind === 'bug' ? 'bug' : null;
  const text = typeof body?.text === 'string' ? body.text.trim().slice(0, 4000) : '';
  if (!kind || text.length < 3) return { error: 'Write a few words first', status: 400 };
  const from = u.email || u.name || 'local';
  const today = +(await q<{ n: string }>(`SELECT count(*) AS n FROM feedback WHERE from_email = $1 AND at > now() - interval '1 day'`, [from])).rows[0].n;
  if (today >= PER_DAY) return { error: 'That is a lot for one day. Try again tomorrow.', status: 429 };
  await q(`INSERT INTO feedback (kind, text, from_email, page, browser) VALUES ($1, $2, $3, $4, $5)`, [
    kind,
    text,
    from,
    typeof body?.page === 'string' ? body.page.slice(0, 60) : '',
    // only the kind of browser and system, never the whole User-Agent
    (({ device, browser: b, os }) => `${b}, ${os}, ${device}`)(parseUA(browser)),
  ]);
  return { ok: true };
}

export async function listFeedback(all: boolean): Promise<Feedback[]> {
  const r = await q<{ id: string; at: Date; kind: Feedback['kind']; text: string; from_email: string; page: string; browser: string; status: Feedback['status'] }>(
    `SELECT id, at, kind, text, from_email, page, browser, status FROM feedback ${all ? '' : `WHERE status IN ('new', 'doing')`} ORDER BY at DESC LIMIT 1000`,
  );
  return r.rows.map((x) => ({ id: x.id, at: x.at.toISOString(), kind: x.kind, text: x.text, from: x.from_email, page: x.page, browser: x.browser, status: x.status }));
}

export async function setStatus(id: unknown, status: unknown) {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id) || typeof status !== 'string' || !STATUSES.includes(status)) return false;
  return !!(await q(`UPDATE feedback SET status = $2 WHERE id = $1`, [id, status])).rowCount;
}

// The nightly runs that copy to the vault hold this token (FEEDBACK_TOKEN): it reads the feedback list and the daily
// visitor numbers (/api/stats/day), and nothing else.
export function readerToken(req: Request) {
  const want = process.env.FEEDBACK_TOKEN || '';
  const got = (req.headers.get('authorization') || '').replace(/^Bearer /, '');
  return want.length >= 32 && got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
