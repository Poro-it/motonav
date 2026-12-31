// Who is asking. A signed-in rider has a session row and a cookie holding its
// token. With sign-in switched off (development only) everyone is the one
// local rider, whose data stays in files as before.
import { createHash, randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { hasDatabase, q } from './db';
import { appUrl, type IdClaims } from './oidc';

export const COOKIE = 'mn_session';
export const PENDING = 'mn_signin';
const DAYS = 30;

// `sub` is the rider's id in Keycloak; `admin` comes from the role there.
// `early`: an admin gave this rider early access on the Bikers tab (lib/mapAccess.ts)
export type User = { id: string; email: string; name: string; sub: string; admin: boolean; early?: boolean };
// LOCAL_ADMIN=1 (development only) makes the local rider an admin, to try admin-only features without sign-in.
export const LOCAL: User = { id: 'local', email: '', name: 'Local rider', sub: '', admin: process.env.NODE_ENV !== 'production' && process.env.LOCAL_ADMIN === '1' };

// Sign-in is on whenever this is a production server. In development it is on
// when a database is configured, unless AUTH_DISABLED=1 says otherwise.
export const authOn = () => process.env.NODE_ENV === 'production' || (hasDatabase() && process.env.AUTH_DISABLED !== '1');

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const secure = () => (process.env.APP_URL || '').startsWith('https://');

export async function currentUser(): Promise<User | null> {
  if (!authOn()) return LOCAL;
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token || token.length > 100) return null;
  const r = await q<User & { stale: boolean }>(
    `SELECT u.id, u.email, u.name, u.sub, u.admin, s.checked < now() - interval '15 minutes' AS stale,
            EXISTS (SELECT 1 FROM rider_levels r WHERE r.email = lower(u.email) AND r.early) AS early
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1 AND s.expires > now()`,
    [sha(token)],
  );
  const row = r.rows[0];
  if (!row) return null;
  const { stale, ...user } = row;
  if (!stale) return user;
  // Every 15 minutes the account is looked up in Keycloak: switched off there means signed out here,
  // and the admin role is whatever it is there now. The first of several requests at once does the looking.
  const mine = await q(`UPDATE sessions SET checked = now() WHERE id = $1 AND checked < now() - interval '15 minutes'`, [sha(token)]);
  if (!mine.rowCount) return user;
  const { riderNow } = await import('./keycloakAdmin');
  const now = await riderNow(user.sub);
  if (!now) {
    // Keycloak did not answer: nobody is thrown out for that, and the next request asks again
    await q(`UPDATE sessions SET checked = now() - interval '14 minutes' WHERE id = $1`, [sha(token)]).catch(() => {});
    return user;
  }
  if (!now.enabled) {
    await q(`DELETE FROM sessions WHERE user_id = $1`, [user.id]);
    return null;
  }
  if (now.admin !== user.admin) await q(`UPDATE users SET admin = $2 WHERE id = $1`, [user.id, now.admin]);
  return { ...user, admin: now.admin };
}

// For API routes: the rider, or the 401 answer to send back.
export async function rider(): Promise<User | NextResponse> {
  try {
    return (await currentUser()) ?? NextResponse.json({ error: 'Sign in first', signIn: true }, { status: 401 });
  } catch {
    return NextResponse.json({ error: 'The account service is not answering' }, { status: 503 });
  }
}

// For admin API routes: the admin, or the answer to send back. Not signed in: 401 (the admin page
// sends the rider to sign in again); signed in but no admin: 403. `change`: the request changes
// something, so it must come from our own pages, not from a form on another site.
export async function requireAdmin(req: Request, opts: { change?: boolean } = {}): Promise<User | NextResponse> {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  if (!authOn() || !user.admin) return NextResponse.json({ error: 'Admins only' }, { status: 403 });
  if (opts.change && req.headers.get('origin') !== appUrl()) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  return user;
}

// The answer when the database (or another service) fails inside a route: JSON the app can read,
// never Next's HTML error page. What went wrong goes to the server log only.
export function serviceDown(where: string, e: unknown, status = 503) {
  console.error(`${where}:`, e instanceof Error ? e.message : e);
  return NextResponse.json({ error: 'The server could not do that just now. Try again in a minute.' }, { status });
}

export async function openSession(claims: IdClaims, idToken: string, roles: string[] = []) {
  const email = (claims.email ?? '').toLowerCase().slice(0, 200);
  const name = (claims.name ?? '').slice(0, 120);
  const u = await q<{ id: string }>(
    `INSERT INTO users (sub, email, name, admin) VALUES ($1, $2, $3, $4)
     ON CONFLICT (sub) DO UPDATE SET email = EXCLUDED.email, name = EXCLUDED.name, admin = EXCLUDED.admin, last_seen = now() RETURNING id`,
    [claims.sub, email, name, roles.includes('admin')],
  );
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + DAYS * 86400_000);
  await q(`DELETE FROM sessions WHERE expires < now()`);
  await q(`INSERT INTO sessions (id, user_id, id_token, expires) VALUES ($1, $2, $3, $4)`, [sha(token), u.rows[0].id, idToken, expires]);
  (await cookies()).set(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: secure(), path: '/', expires });
  return u.rows[0].id;
}

// Ends the session; returns the ID token Keycloak wants at sign-out.
export async function closeSession(): Promise<string | null> {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  jar.delete(COOKIE);
  if (!token) return null;
  const r = await q<{ id_token: string | null }>(`DELETE FROM sessions WHERE id = $1 RETURNING id_token`, [sha(token)]);
  return r.rows[0]?.id_token ?? null;
}

export const pendingCookie = (value: string) => ({ name: PENDING, value, httpOnly: true, sameSite: 'lax' as const, secure: secure(), path: '/api/auth', maxAge: 600 });
