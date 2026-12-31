// Invite links: an admin makes a link that a set number of riders can use
// before a date. Whoever opens it chooses an email and a password and gets an
// account. The code in the link is the only key, so it is long and random.
import { randomBytes } from 'node:crypto';
import { q } from './db';
import { joinRider } from './keycloakAdmin';

export type InviteLink = { code: string; label: string; maxUses: number; used: number; expires: string; revoked: boolean; created: string; open: boolean };
const CODE = /^[A-Za-z0-9_-]{20,40}$/;
export const validCode = (c: unknown): c is string => typeof c === 'string' && CODE.test(c);

type LinkRow = { code: string; label: string; max_uses: number; used: number; expires: Date; revoked: boolean; created: Date };
const row = (x: LinkRow): InviteLink => ({
  code: x.code,
  label: x.label,
  maxUses: x.max_uses,
  used: x.used,
  expires: x.expires.toISOString(),
  revoked: x.revoked,
  created: x.created.toISOString(),
  open: !x.revoked && x.used < x.max_uses && x.expires.getTime() > Date.now(),
});

export async function listLinks(): Promise<InviteLink[]> {
  return (await q<LinkRow>(`SELECT * FROM invite_links ORDER BY created DESC LIMIT 200`)).rows.map(row);
}

export async function makeLink(label: string, maxUses: number, days: number, by: string): Promise<InviteLink> {
  const code = randomBytes(18).toString('base64url');
  const r = await q<LinkRow>(`INSERT INTO invite_links (code, label, max_uses, expires, created_by) VALUES ($1, $2, $3, now() + make_interval(days => $4), $5) RETURNING *`, [
    code,
    label,
    maxUses,
    days,
    by,
  ]);
  return row(r.rows[0]);
}

export async function revokeLink(code: string) {
  return !!(await q(`UPDATE invite_links SET revoked = true WHERE code = $1`, [code])).rowCount;
}

// Is the link still good? For the page that shows the form.
export async function linkOpen(code: string): Promise<{ left: number } | null> {
  if (!validCode(code)) return null;
  const r = await q<{ left: number }>(`SELECT max_uses - used AS left FROM invite_links WHERE code = $1 AND NOT revoked AND used < max_uses AND expires > now()`, [code]);
  return r.rows[0] ?? null;
}

// Takes one place on the link, then makes the account; the place is given back if that fails.
// `link`: what the owner's notice says about the link that was used.
export type JoinedLink = { label: string; used: number; maxUses: number };
export async function join(code: string, email: string, name: string, password: string): Promise<{ ok: true; link: JoinedLink | null } | { exists: true } | { error: string; status: number }> {
  if (!validCode(code)) return { error: 'This invite link is not valid', status: 404 };
  const took = await q(`UPDATE invite_links SET used = used + 1 WHERE code = $1 AND NOT revoked AND used < max_uses AND expires > now()`, [code]);
  if (!took.rowCount) return { error: 'This invite link has been used up or has run out', status: 410 };
  let out: Awaited<ReturnType<typeof joinRider>>;
  try {
    out = await joinRider(email, name, password);
  } catch (e) {
    console.error('sign-up: Keycloak did not answer:', e instanceof Error ? e.message : e);
    out = { error: 'The account service is not answering. Try again in a minute.', status: 503 };
  }
  if ('error' in out) {
    await q(`UPDATE invite_links SET used = used - 1 WHERE code = $1 AND used > 0`, [code]);
    // An address that has an account already: the caller answers as if it had worked, so a link cannot be used to test addresses.
    if ('exists' in out) return { exists: true };
    return { error: out.error, status: out.status };
  }
  // The account is made: from here on nothing may turn the answer into "try again", or the retry
  // would find the address taken. A failed note is written to the log and the rider is still in.
  // (invite_joins is kept 90 days: lib/retention.ts.)
  await q(`INSERT INTO invite_joins (code, email) VALUES ($1, $2)`, [code, email]).catch((e) => console.error('sign-up: invite note not written:', e instanceof Error ? e.message : e));
  await q(`DELETE FROM waitlist WHERE email = $1`, [email]).catch(() => {});
  const l = (await q<{ label: string; used: number; max_uses: number }>(`SELECT label, used, max_uses FROM invite_links WHERE code = $1`, [code]).catch(() => null))?.rows[0];
  // the code itself is not passed on: it opens the link for as long as it has places left
  return { ok: true, link: l ? { label: l.label, used: l.used, maxUses: l.max_uses } : null };
}

// The waiting list. Only someone holding a link we really made gets on it, the
// list has a ceiling, and an address is on it once: that keeps strangers from filling it.
export type Waiting = { email: string; name: string; link: string; at: string };
const WAITING_MAX = 2000;
const WAITING_PER_LINK = 200;
export async function addWaiting(code: unknown, email: string, name: string): Promise<{ ok: true; link: string; fresh: boolean; onLink: number } | { error: string; status: number }> {
  if (!validCode(code)) return { error: 'This invite link is not valid', status: 404 };
  // a link that was taken back, or ran out long ago, takes nobody
  const l = (await q<{ label: string }>(`SELECT label FROM invite_links WHERE code = $1 AND NOT revoked AND (used >= max_uses OR expires <= now()) AND expires > now() - interval '90 days'`, [code])).rows[0];
  if (!l) return { error: 'This invite link is not valid', status: 404 };
  const onLink = (await q<{ n: number }>(`SELECT count(*)::int AS n FROM waitlist WHERE code = $1`, [code])).rows[0].n;
  if (onLink >= WAITING_PER_LINK) return { error: 'The waiting list is full for now. Try again later.', status: 429 };
  if ((await q<{ n: number }>(`SELECT count(*)::int AS n FROM waitlist`)).rows[0].n >= WAITING_MAX) return { error: 'The waiting list is full for now. Try again later.', status: 429 };
  const r = await q(`INSERT INTO waitlist (email, name, code) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING`, [email, name, code]);
  return { ok: true, link: l.label, fresh: !!r.rowCount, onLink: onLink + 1 };
}
// From the form on the landing page: no link, so the code is SITE_CODE (never a real link's code,
// which is longer). It has its own ceiling, and /api/join limits how often one address may send.
export const SITE_CODE = 'site';
const WAITING_FROM_SITE = 1000;
export async function addSiteWaiting(email: string, name: string): Promise<{ ok: true; fresh: boolean; fromSite: number } | { error: string; status: number }> {
  const fromSite = (await q<{ n: number }>(`SELECT count(*)::int AS n FROM waitlist WHERE code = $1`, [SITE_CODE])).rows[0].n;
  if (fromSite >= WAITING_FROM_SITE) return { error: 'The waiting list is full for now. Try again later.', status: 429 };
  if ((await q<{ n: number }>(`SELECT count(*)::int AS n FROM waitlist`)).rows[0].n >= WAITING_MAX) return { error: 'The waiting list is full for now. Try again later.', status: 429 };
  const r = await q(`INSERT INTO waitlist (email, name, code) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING`, [email, name, SITE_CODE]);
  return { ok: true, fresh: !!r.rowCount, fromSite: fromSite + 1 };
}
export async function listWaiting(): Promise<Waiting[]> {
  const r = await q<{ email: string; name: string; label: string | null; code: string; at: Date }>(
    `SELECT w.email, w.name, l.label, w.code, w.at FROM waitlist w LEFT JOIN invite_links l ON l.code = w.code ORDER BY w.at LIMIT 500`,
  );
  return r.rows.map((x) => ({ email: x.email, name: x.name, link: x.label ?? (x.code === SITE_CODE ? 'website' : ''), at: x.at.toISOString() }));
}
export async function dropWaiting(email: string) {
  return !!(await q(`DELETE FROM waitlist WHERE email = lower($1)`, [email])).rowCount;
}
