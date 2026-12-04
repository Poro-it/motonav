// Who is asking. A signed-in rider has a session row and a cookie holding its
// token. With sign-in switched off (development only) everyone is the one
// local rider, whose data stays in files as before.
import { createHash, randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { hasDatabase, q } from './db';
import type { IdClaims } from './oidc';

export const COOKIE = 'mn_session';
export const PENDING = 'mn_signin';
const DAYS = 30;

// `sub` is the rider's id in Keycloak; `admin` comes from the role there.
export type User = { id: string; email: string; name: string; sub: string; admin: boolean };
export const LOCAL: User = { id: 'local', email: '', name: 'Local rider', sub: '', admin: false };

// Sign-in is on whenever this is a production server. In development it is on
// when a database is configured, unless AUTH_DISABLED=1 says otherwise.
export const authOn = () => process.env.NODE_ENV === 'production' || (hasDatabase() && process.env.AUTH_DISABLED !== '1');

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const secure = () => (process.env.APP_URL || '').startsWith('https://');

export async function currentUser(): Promise<User | null> {
  if (!authOn()) return LOCAL;
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token || token.length > 100) return null;
  const r = await q<User>(
    `SELECT u.id, u.email, u.name, u.sub, u.admin FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1 AND s.expires > now()`,
    [sha(token)],
  );
  return r.rows[0] ?? null;
}

// For API routes: the rider, or the 401 answer to send back.
export async function rider(): Promise<User | NextResponse> {
  try {
    return (await currentUser()) ?? NextResponse.json({ error: 'Sign in first', signIn: true }, { status: 401 });
  } catch {
    return NextResponse.json({ error: 'The account service is not answering' }, { status: 503 });
  }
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
