// Invite links: an admin makes a link that a set number of riders can use
// before a date. Whoever opens it chooses an email and a password and gets an
// account. The code in the link is the only key, so it is long and random.
import { randomBytes } from 'node:crypto';
import { q } from './db';
import { joinRider } from './keycloakAdmin';

export type InviteLink = { code: string; label: string; maxUses: number; used: number; expires: string; revoked: boolean; created: string; open: boolean };
const CODE = /^[A-Za-z0-9_-]{20,40}$/;
export const validCode = (c: unknown): c is string => typeof c === 'string' && CODE.test(c);

const row = (x: any): InviteLink => ({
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
  return (await q(`SELECT * FROM invite_links ORDER BY created DESC LIMIT 200`)).rows.map(row);
}

export async function makeLink(label: string, maxUses: number, days: number, by: string): Promise<InviteLink> {
  const code = randomBytes(18).toString('base64url');
  const r = await q(`INSERT INTO invite_links (code, label, max_uses, expires, created_by) VALUES ($1, $2, $3, now() + make_interval(days => $4), $5) RETURNING *`, [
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
export async function join(code: string, email: string, name: string, password: string): Promise<{ ok: true } | { error: string; status: number }> {
  if (!validCode(code)) return { error: 'This invite link is not valid', status: 404 };
  const took = await q(`UPDATE invite_links SET used = used + 1 WHERE code = $1 AND NOT revoked AND used < max_uses AND expires > now()`, [code]);
  if (!took.rowCount) return { error: 'This invite link has been used up or has run out', status: 410 };
  let out: Awaited<ReturnType<typeof joinRider>>;
  try {
    out = await joinRider(email, name, password);
  } catch {
    out = { error: 'The account service is not answering. Try again in a minute.' };
  }
  if ('error' in out) {
    await q(`UPDATE invite_links SET used = used - 1 WHERE code = $1`, [code]);
    return { error: out.error, status: 400 };
  }
  await q(`INSERT INTO invite_joins (code, email) VALUES ($1, $2)`, [code, email]);
  return { ok: true };
}
