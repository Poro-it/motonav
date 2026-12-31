// The admin screen's hands in Keycloak: list riders, invite, new one-time
// password, remove. MotoNav signs in to Keycloak as its own client (service
// account with rights over users of this realm only); no admin password is
// kept in the app.
import { randomBytes } from 'node:crypto';
import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { appUrl, CLIENT, clientSecret, kcInternal, REALM } from './oidc';
import { q } from './db';

let token: { value: string; until: number } | null = null;

async function serviceToken() {
  if (token && token.until > Date.now() + 10_000) return token.value;
  const r = await fetch(`${kcInternal()}/realms/${REALM}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: CLIENT, client_secret: clientSecret() }),
  });
  if (!r.ok) throw new Error(`Keycloak refused MotoNav's own login (${r.status})`);
  const t = await r.json();
  token = { value: t.access_token, until: Date.now() + (t.expires_in ?? 60) * 1000 };
  return token.value;
}

// Why Keycloak refused our token: its own reason plus the token's claims (never the token itself).
function explain401(r: Response, tok: string) {
  let claims: Record<string, unknown> = {};
  try {
    const c = JSON.parse(Buffer.from(tok.split('.')[1] ?? '', 'base64url').toString('utf8'));
    claims = {
      iss: c.iss, azp: c.azp, aud: c.aud, typ: c.typ, sub: c.sub ? 'yes' : 'no', scope: c.scope,
      roles: c.resource_access?.['realm-management']?.roles ?? null,
      expiresIn: typeof c.exp === 'number' ? c.exp - Math.floor(Date.now() / 1000) : null,
    };
  } catch {
    claims = { unreadable: true };
  }
  console.error('keycloak admin 401:', r.headers.get('www-authenticate') ?? '(no reason given)', JSON.stringify(claims));
}

async function kc(method: string, path: string, body?: unknown) {
  const send = async () => {
    const tok = await serviceToken();
    const r = await fetch(`${kcInternal()}/admin/realms/${REALM}${path}`, {
      method,
      headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(10000),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { r, tok };
  };
  const first = await send();
  if (first.r.status !== 401) return first.r;
  explain401(first.r, first.tok);
  token = null; // a token from before a Keycloak restart or upgrade: get a fresh one and try once more
  return (await send()).r;
}

const ID = /^[0-9a-f-]{36}$/;
export const validRiderId = (id: unknown): id is string => typeof id === 'string' && ID.test(id);
const oneTime = () => randomBytes(9).toString('base64url');

export type Rider = { id: string; email: string; name: string; admin: boolean; early: boolean; invited: string; lastSeen: string | null; waiting: boolean; removed: string | null };

let clientUuid: string | null = null;
async function clientId() {
  if (clientUuid) return clientUuid;
  const r = await kc('GET', `/clients?clientId=${CLIENT}`);
  if (!r.ok) throw new Error(`Keycloak would not show the client (${r.status})`);
  clientUuid = (await r.json())[0]?.id ?? null;
  if (!clientUuid) throw new Error('The MotoNav client is missing in Keycloak');
  return clientUuid;
}

export async function listRiders(): Promise<Rider[]> {
  const [users, admins, seen, levels] = await Promise.all([
    kc('GET', '/users?max=1000&briefRepresentation=false'),
    kc('GET', `/clients/${await clientId()}/roles/admin/users?max=1000`),
    q<{ sub: string; last_seen: Date }>(`SELECT sub, last_seen FROM users`),
    q<{ email: string }>(`SELECT email FROM rider_levels WHERE early`),
  ]);
  const removed = new Map((await q<{ sub: string; removed_at: Date }>(`SELECT sub, removed_at FROM removed_riders`)).rows.map((r) => [r.sub, r.removed_at.toISOString()]));
  const early = new Set(levels.rows.map((r) => r.email));
  if (!users.ok) throw new Error(`Keycloak would not list the riders (${users.status})`);
  const adminIds = new Set<string>(admins.ok ? (await admins.json()).map((u: { id: string }) => u.id) : []);
  const lastSeen = new Map(seen.rows.map((r) => [r.sub, r.last_seen.toISOString()]));
  type KcUser = { id: string; username?: string; email?: string; firstName?: string; lastName?: string; createdTimestamp?: number; requiredActions?: unknown };
  return ((await users.json()) as KcUser[])
    .filter((u) => !String(u.username ?? '').startsWith('service-account-'))
    .map((u) => ({
      id: u.id,
      email: u.email ?? u.username ?? '',
      name: [u.firstName, u.lastName].filter(Boolean).join(' '),
      admin: adminIds.has(u.id),
      early: early.has(String(u.email ?? u.username ?? '').toLowerCase()),
      invited: new Date(u.createdTimestamp ?? 0).toISOString(),
      lastSeen: lastSeen.get(u.id) ?? null,
      // still holding a one-time password: has not finished the first sign-in
      waiting: Array.isArray(u.requiredActions) && u.requiredActions.includes('UPDATE_PASSWORD'),
      // removed by an admin: switched off, and deleted for good KEEP_DAYS after this date
      removed: removed.get(u.id) ?? null,
    }))
    .sort((a: Rider, b: Rider) => b.invited.localeCompare(a.invited));
}

// With mail switched on (INVITE_BY_MAIL=1) the rider gets a link by email, good for a week,
// to set their own password; opening it also proves the address is theirs.
async function mailInvite(email: string, first: string, last: string): Promise<{ mailed: true } | { error: string } | null> {
  const r = await kc('POST', '/users', { username: email, email, emailVerified: false, enabled: true, firstName: first, lastName: last, requiredActions: ['UPDATE_PASSWORD', 'VERIFY_EMAIL'] });
  if (r.status === 409) return { error: 'That address already has an account' };
  const id = r.headers.get('location')?.split('/').pop();
  if (!r.ok || !validRiderId(id)) return { error: `Keycloak would not create the rider (${r.status})` };
  const sent = await kc('PUT', `/users/${id}/execute-actions-email?lifespan=604800&client_id=${CLIENT}&redirect_uri=${encodeURIComponent(`${appUrl()}/app`)}`, ['UPDATE_PASSWORD', 'VERIFY_EMAIL']);
  if (sent.ok) return { mailed: true };
  await kc('DELETE', `/users/${id}`); // the mail did not go: start clean, with a one-time password instead
  return null;
}

// Creates the rider. By email when that is switched on; otherwise (or when the mail
// will not go) with a one-time password, which is returned once and stored nowhere.
export async function inviteRider(email: string, name: string): Promise<{ password: string } | { mailed: true } | { error: string }> {
  const [first, ...rest] = name.split(' ');
  if (process.env.INVITE_BY_MAIL === '1') {
    const out = await mailInvite(email, first ?? '', rest.join(' '));
    if (out) return out;
  }
  const password = oneTime();
  const r = await kc('POST', '/users', {
    username: email,
    email,
    emailVerified: true,
    enabled: true,
    firstName: first ?? '',
    lastName: rest.join(' '),
    credentials: [{ type: 'password', value: password, temporary: true }],
  });
  if (r.status === 409) return { error: 'That address already has an account' };
  if (!r.ok) return { error: `Keycloak would not create the rider (${r.status})` };
  return { password };
}

// A rider who came by an invite link and chose a password themselves.
// Nobody has checked that the address is theirs, so it is not marked as verified.
// `status`: what the sign-up form answers. 400 the rider can fix it, 503 the account service is at fault.
export async function joinRider(email: string, name: string, password: string): Promise<{ ok: true } | { error: string; status: number; exists?: true }> {
  const [first, ...rest] = name.split(' ');
  const r = await kc('POST', '/users', {
    username: email,
    email,
    emailVerified: false,
    enabled: true,
    firstName: first ?? '',
    lastName: rest.join(' '),
    credentials: [{ type: 'password', value: password, temporary: false }],
  });
  if (r.status === 409) return { error: 'That address already has an account. Sign in instead.', status: 409, exists: true };
  if (r.status === 400) {
    // Keycloak says why in errorMessage: a password rule, or something about the address or the name
    const why = String(((await r.json().catch(() => null)) as { errorMessage?: unknown } | null)?.errorMessage ?? '');
    if (/password/i.test(why)) return { error: 'That password is not allowed. Use at least 10 characters, and not your name or address.', status: 400 };
    if (/email/i.test(why)) return { error: 'That email address was not accepted. Check it and try again.', status: 400 };
    console.error('sign-up refused by Keycloak:', why.slice(0, 200));
    return { error: 'The account could not be made with those details. Check the name and address and try again.', status: 400 };
  }
  if (!r.ok) {
    console.error('sign-up: Keycloak answered', r.status);
    return { error: 'The account service is not answering. Try again in a minute.', status: 503 };
  }
  return { ok: true };
}

export async function newPassword(id: string): Promise<{ password: string } | { error: string }> {
  const password = oneTime();
  const r = await kc('PUT', `/users/${id}/reset-password`, { type: 'password', value: password, temporary: true });
  if (!r.ok) return { error: `Keycloak would not set a new password (${r.status})` };
  await kc('POST', `/users/${id}/logout`); // signed out of Keycloak everywhere
  await q(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE sub = $1)`, [id]);
  return { password };
}

// A rider's level, set by an admin: 'public' (the default every new rider gets), 'early' or 'admin'.
// Admin is the client role in Keycloak; early access is our own row. It counts from the rider's next request.
export async function setRiderLevel(id: string, level: 'public' | 'early' | 'admin', by: string): Promise<{ ok: true } | { error: string }> {
  const u = await kc('GET', `/users/${id}`);
  if (!u.ok) return { error: `Keycloak would not show the rider (${u.status})` };
  const who = await u.json();
  const email = String(who.email ?? who.username ?? '').toLowerCase();
  if (!email) return { error: 'This rider has no email address' };
  const client = await clientId();
  const role = await kc('GET', `/clients/${client}/roles/admin`);
  if (!role.ok) return { error: `Keycloak would not show the admin role (${role.status})` };
  const { id: roleId, name } = await role.json();
  const r = await kc(level === 'admin' ? 'POST' : 'DELETE', `/users/${id}/role-mappings/clients/${client}`, [{ id: roleId, name }]);
  if (!r.ok) return { error: `Keycloak would not change the role (${r.status})` };
  await q(`UPDATE users SET admin = $2 WHERE sub = $1`, [id, level === 'admin']); // otherwise it would wait for the next sign-in
  await q(
    `INSERT INTO rider_levels (email, early, set_by) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO UPDATE SET early = EXCLUDED.early, set_by = EXCLUDED.set_by, set_at = now()`,
    [email, level === 'early', by],
  );
  return { ok: true };
}

// How long a rider removed by an admin can still be brought back.
export const KEEP_DAYS = 14;

// Switches the sign-in account on or off, leaving everything else about it as it is.
async function setEnabled(id: string, enabled: boolean): Promise<{ email: string } | { error: string }> {
  const u = await kc('GET', `/users/${id}`);
  if (!u.ok) return { error: `Keycloak would not show the rider (${u.status})` };
  const who = await u.json();
  const r = await kc('PUT', `/users/${id}`, { ...who, enabled });
  if (!r.ok) return { error: `Keycloak would not change the account (${r.status})` };
  return { email: String(who.email ?? who.username ?? '').toLowerCase() };
}

// An admin removes a rider: the account is switched off and signed out now, and deleted for good after KEEP_DAYS.
// `email`: the rider's address, so the caller can tell them (empty when Keycloak has none).
export async function removeRider(id: string, by: string): Promise<{ ok: true; email: string } | { error: string }> {
  await q(`INSERT INTO removed_riders (sub, removed_by) VALUES ($1, $2) ON CONFLICT (sub) DO NOTHING`, [id, by]);
  const off = await setEnabled(id, false);
  if ('error' in off) {
    await q(`DELETE FROM removed_riders WHERE sub = $1`, [id]);
    return off;
  }
  await q(`UPDATE removed_riders SET email = $2 WHERE sub = $1`, [id, off.email]);
  await kc('POST', `/users/${id}/logout`);
  await q(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE sub = $1)`, [id]);
  // out of any group ride at once: a ride they lead ends, their place in others' rides and their follow links go
  const mine = `(SELECT id FROM users WHERE sub = $1)`;
  await q(`UPDATE group_rides SET ended = now() WHERE ended IS NULL AND leader IN ${mine}`, [id]);
  await q(`UPDATE group_members SET state = 'left' WHERE state IN ('in', 'asked') AND user_id IN ${mine}`, [id]);
  await q(`DELETE FROM follow_links WHERE user_id IN ${mine}`, [id]);
  return { ok: true, email: off.email };
}

// What an admin did, for the record (the Bikers and Invite links tabs). Never stops the action itself.
export async function logAdmin(by: string, action: string, target = '') {
  try {
    await q(`INSERT INTO admin_log (by_email, action, target) VALUES ($1, $2, $3)`, [by.slice(0, 200), action.slice(0, 60), target.slice(0, 200)]);
    await q(`DELETE FROM admin_log WHERE at < now() - interval '1 year'`);
  } catch {
    /* the log is down, the action still counts */
  }
}

// Is this account still switched on in Keycloak, and is it still an admin? null: Keycloak did not answer.
export async function riderNow(sub: string): Promise<{ enabled: boolean; admin: boolean } | null> {
  try {
    const u = await kc('GET', `/users/${sub}`);
    if (u.status === 404) return { enabled: false, admin: false };
    if (!u.ok) return null;
    const enabled = (await u.json()).enabled !== false;
    const roles = await kc('GET', `/users/${sub}/role-mappings/clients/${await clientId()}/composite`);
    if (!roles.ok) return null;
    const list = (await roles.json()) as { name?: string }[];
    return { enabled, admin: Array.isArray(list) && list.some((r) => r.name === 'admin') };
  } catch {
    return null;
  }
}

// Brings back a rider removed within the last KEEP_DAYS, with everything they saved.
export async function restoreRider(id: string): Promise<{ ok: true } | { error: string }> {
  const on = await setEnabled(id, true);
  if ('error' in on) return on;
  await q(`DELETE FROM removed_riders WHERE sub = $1`, [id]);
  return { ok: true };
}

export const isRemoved = async (id: string) => !!(await q(`SELECT 1 FROM removed_riders WHERE sub = $1`, [id])).rowCount;

// Deletes for good the riders whose KEEP_DAYS are over. Looked at no more than once an hour;
// called where riders and admins pass by, so it needs no timer of its own. A rider that could not
// be deleted is written to the log, tried again in ten minutes, and the owner gets a mail (one a day).
let purgedAt = 0;
const HOUR = 3600_000;
export async function purgeDue() {
  if (Date.now() - purgedAt < HOUR) return;
  purgedAt = Date.now(); // taken at once, so two requests at the same moment do not both start
  const failed: string[] = [];
  try {
    const due = await q<{ sub: string }>(`SELECT sub FROM removed_riders WHERE removed_at < now() - make_interval(days => $1)`, [KEEP_DAYS]);
    for (const r of due.rows) {
      const out = await purgeRider(r.sub).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
      if ('error' in out) {
        console.error('purge of a removed rider failed:', r.sub, out.error);
        failed.push(`${r.sub}: ${out.error}`);
      } else await logAdmin('system', `deleted for good after ${KEEP_DAYS} days`, r.sub);
    }
  } catch (e) {
    console.error('purge of removed riders could not run:', e instanceof Error ? e.message : e);
    failed.push(`the list could not be read: ${e instanceof Error ? e.message : e}`);
  }
  if (failed.length) purgedAt = Date.now() - HOUR + 600_000; // again in ten minutes, not in an hour
  await eraseAgain().catch((e) => console.error('erasure log check failed:', e instanceof Error ? e.message : e));
  const { dailyCleanup } = await import('./retention');
  await dailyCleanup().catch((e) => console.error('clean-up failed:', e instanceof Error ? e.message : e));
  const { tellOnce, watchServer } = await import('./watch');
  if (failed.length)
    await tellOnce('purge', 'MotoNav: removed riders are overdue for deletion', [
      `${failed.length} rider(s) removed more than ${KEEP_DAYS} days ago could not be deleted for good. It is tried again every ten minutes.`,
      '',
      ...failed.slice(0, 20),
      '',
      'Usually MotoNav lost its rights in Keycloak, or Keycloak is down. The Bikers tab lists the riders still on hold.',
    ]).catch(() => {});
  await watchServer().catch(() => {});
}

// The erasure log: the Keycloak id and the day of every account deleted for good, one a line, in a
// file beside the riders' files. It holds no name and no address. Its job: when a backup is put
// back, the riders erased since that backup was made would be back too. They are in this log, so
// they are erased again within the hour, without anyone having to remember. (After restoring an
// old copy, put the newest erased.log back first: infra/server/README-backup.md.)
const ERASED = join(process.cwd(), 'user-data', 'erased.log');
async function noteErased(sub: string) {
  await appendFile(ERASED, `${sub} ${new Date().toISOString().slice(0, 10)}\n`).catch((e) => console.error('erasure log not written:', e instanceof Error ? e.message : e));
}
async function eraseAgain() {
  const text = await readFile(ERASED, 'utf8').catch(() => '');
  const subs = [...new Set(text.split('\n').map((l) => l.split(' ')[0]).filter(validRiderId))];
  if (!subs.length) return;
  const back = await q<{ sub: string }>(`SELECT sub FROM users WHERE sub = ANY($1)`, [subs]);
  for (const r of back.rows) {
    console.error('a rider erased earlier is back (a restored backup?): erasing again', r.sub);
    await purgeRider(r.sub).catch(() => {});
  }
}

// Deletes the account and everything the rider saved, at once and for good.
export async function purgeRider(id: string): Promise<{ ok: true } | { error: string }> {
  // The address, from wherever it is known: a rider who never signed in has no row of their own here.
  const known = await kc('GET', `/users/${id}`);
  const fromKc = known.ok ? String((await known.json()).email ?? '').toLowerCase() : '';
  // Noted before anything is deleted, with its days already over: if a step below fails,
  // purgeDue() finds the note and finishes the job. The note goes last.
  await q(
    `INSERT INTO removed_riders (sub, email, removed_by, removed_at) VALUES ($1, $2, 'purge', now() - make_interval(days => $3))
     ON CONFLICT (sub) DO UPDATE SET removed_at = LEAST(removed_riders.removed_at, EXCLUDED.removed_at), email = COALESCE(NULLIF(removed_riders.email, ''), EXCLUDED.email)`,
    [id, fromKc, KEEP_DAYS + 1],
  );
  const noted = (await q<{ email: string }>(`SELECT email FROM removed_riders WHERE sub = $1`, [id])).rows[0]?.email ?? '';
  const r = await kc('DELETE', `/users/${id}`);
  if (!r.ok && r.status !== 404) return { error: `Keycloak would not remove the rider (${r.status})` };
  const gone = await q<{ email: string; id: string }>(`DELETE FROM users WHERE sub = $1 RETURNING email, id`, [id]); // sessions, places, routes, friends and rides go with it
  // long plans have no link to users (rider is "<user id>:<level>"), so they go by hand
  if (gone.rows[0]?.id) {
    await q(`DELETE FROM plan_jobs WHERE rider LIKE $1`, [`${gone.rows[0].id}:%`]);
    await q(`DELETE FROM rate_limits WHERE key LIKE $1`, [`%:${gone.rows[0].id}`]);
  }
  // What was filed under the email: the invite record, level and waiting-list place go, and feedback stays as text with no sender or browser.
  for (const email of new Set([gone.rows[0]?.email, noted, fromKc].filter(Boolean).map((e) => String(e).toLowerCase()))) {
    await q(`DELETE FROM invite_joins WHERE lower(email) = $1`, [email]);
    await q(`DELETE FROM rider_levels WHERE email = $1`, [email]);
    await q(`DELETE FROM waitlist WHERE email = $1`, [email]);
    await q(`UPDATE feedback SET from_email = '', browser = '' WHERE lower(from_email) = $1`, [email]);
  }
  await q(`DELETE FROM removed_riders WHERE sub = $1`, [id]);
  await noteErased(id);
  return { ok: true };
}
