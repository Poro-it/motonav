// The admin screen's hands in Keycloak: list riders, invite, new one-time
// password, remove. MotoNav signs in to Keycloak as its own client (service
// account with rights over users of this realm only); no admin password is
// kept in the app.
import { randomBytes } from 'node:crypto';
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

async function kc(method: string, path: string, body?: unknown) {
  const r = await fetch(`${kcInternal()}/admin/realms/${REALM}${path}`, {
    method,
    headers: { Authorization: `Bearer ${await serviceToken()}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(10000),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return r;
}

const ID = /^[0-9a-f-]{36}$/;
export const validRiderId = (id: unknown): id is string => typeof id === 'string' && ID.test(id);
const oneTime = () => randomBytes(9).toString('base64url');

export type Rider = { id: string; email: string; name: string; admin: boolean; invited: string; lastSeen: string | null; waiting: boolean };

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
  const [users, admins, seen] = await Promise.all([
    kc('GET', '/users?max=1000&briefRepresentation=false'),
    kc('GET', `/clients/${await clientId()}/roles/admin/users?max=1000`),
    q<{ sub: string; last_seen: Date }>(`SELECT sub, last_seen FROM users`),
  ]);
  if (!users.ok) throw new Error(`Keycloak would not list the riders (${users.status})`);
  const adminIds = new Set<string>(admins.ok ? (await admins.json()).map((u: { id: string }) => u.id) : []);
  const lastSeen = new Map(seen.rows.map((r) => [r.sub, r.last_seen.toISOString()]));
  return (await users.json())
    .filter((u: any) => !String(u.username ?? '').startsWith('service-account-'))
    .map((u: any) => ({
      id: u.id,
      email: u.email ?? u.username ?? '',
      name: [u.firstName, u.lastName].filter(Boolean).join(' '),
      admin: adminIds.has(u.id),
      invited: new Date(u.createdTimestamp ?? 0).toISOString(),
      lastSeen: lastSeen.get(u.id) ?? null,
      // still holding a one-time password: has not finished the first sign-in
      waiting: Array.isArray(u.requiredActions) && u.requiredActions.includes('UPDATE_PASSWORD'),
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
export async function joinRider(email: string, name: string, password: string): Promise<{ ok: true } | { error: string }> {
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
  if (r.status === 409) return { error: 'That address already has an account. Sign in instead.' };
  if (r.status === 400) return { error: 'Keycloak did not accept that password. Use at least 10 characters.' };
  if (!r.ok) return { error: `The account could not be created (${r.status})` };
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

// Removes the account and everything the rider saved.
export async function removeRider(id: string): Promise<{ ok: true } | { error: string }> {
  const r = await kc('DELETE', `/users/${id}`);
  if (!r.ok && r.status !== 404) return { error: `Keycloak would not remove the rider (${r.status})` };
  const gone = await q<{ email: string }>(`DELETE FROM users WHERE sub = $1 RETURNING email`, [id]); // sessions, places and routes go with it
  // What was filed under the email: the invite record goes, and feedback stays as text with no sender.
  const email = gone.rows[0]?.email;
  if (email) {
    await q(`DELETE FROM invite_joins WHERE email = $1`, [email]);
    await q(`UPDATE feedback SET from_email = '' WHERE from_email = $1`, [email]);
  }
  return { ok: true };
}
