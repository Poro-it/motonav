// Sign-in through Keycloak (OpenID Connect, authorization code flow with PKCE),
// the same way Burohub does it, with one realm and no organizations.
//
// The ID token is taken straight from Keycloak's token endpoint over a back
// channel where MotoNav authenticates with the client secret, so per OIDC Core
// 3.1.3.7 its claims are checked (issuer, audience, expiry, nonce) without
// verifying the signature.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const REALM = 'motonav';
export const CLIENT = 'motonav';

const SECRET = () => {
  const s = process.env.AUTH_SECRET || '';
  if (s.length < 32) throw new Error('AUTH_SECRET must be set (32+ characters)');
  return s;
};
// Browser-facing Keycloak address, and the server-to-server one (they differ on the server).
export const kcPublic = () => (process.env.KEYCLOAK_PUBLIC_URL || process.env.KEYCLOAK_URL || 'http://localhost:8280').replace(/\/$/, '');
export const kcInternal = () => (process.env.KEYCLOAK_URL || 'http://localhost:8280').replace(/\/$/, '');
export const appUrl = () => (process.env.APP_URL || 'http://localhost:3300').replace(/\/$/, '');
const redirectUri = () => `${appUrl()}/api/auth/callback`;
// Derived, never stored: scripts/keycloak-setup.mjs works out the same value.
export const clientSecret = () => createHmac('sha256', SECRET()).update('kc-client:' + REALM).digest('base64url');
const b64url = (b: Buffer) => b.toString('base64url');
const realmUrl = (base: string) => `${base}/realms/${REALM}/protocol/openid-connect`;

// Short-lived, signed state for one sign-in attempt, kept in a cookie.
export type Pending = { state: string; nonce: string; verifier: string; exp: number; next: string };
const seal = (p: Pending) => {
  const body = b64url(Buffer.from(JSON.stringify(p)));
  return `${body}.${createHmac('sha256', SECRET()).update('oidc:' + body).digest('base64url')}`;
};
export function openPending(v: string | undefined): Pending | null {
  if (!v) return null;
  const [body, mac] = v.split('.');
  if (!body || !mac) return null;
  const want = createHmac('sha256', SECRET()).update('oidc:' + body).digest();
  const got = Buffer.from(mac, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString()) as Pending;
    return p.exp > Date.now() ? p : null;
  } catch {
    return null;
  }
}

// Only a path on this site may be the place to return to.
export const safeNext = (next: string | null) => (next && next.startsWith('/') && !next.startsWith('//') && !next.includes('\\') ? next : '/app');

export function startLogin(next: string) {
  const p: Pending = {
    state: b64url(randomBytes(24)),
    nonce: b64url(randomBytes(24)),
    verifier: b64url(randomBytes(48)),
    exp: Date.now() + 10 * 60_000,
    next: safeNext(next),
  };
  const url = new URL(`${realmUrl(kcPublic())}/auth`);
  url.search = new URLSearchParams({
    client_id: CLIENT,
    response_type: 'code',
    scope: 'openid email profile',
    redirect_uri: redirectUri(),
    state: p.state,
    nonce: p.nonce,
    code_challenge: b64url(createHash('sha256').update(p.verifier).digest()),
    code_challenge_method: 'S256',
  }).toString();
  return { url: url.toString(), cookie: seal(p) };
}

export type IdClaims = { sub: string; email?: string; email_verified?: boolean; name?: string };

export async function finishLogin(p: Pending, code: string): Promise<{ claims: IdClaims; idToken: string; roles: string[] }> {
  const r = await fetch(`${realmUrl(kcInternal())}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri(),
      code_verifier: p.verifier,
      client_id: CLIENT,
      client_secret: clientSecret(),
    }),
  });
  if (!r.ok) throw new Error(`Sign-in could not be completed (${r.status})`);
  const tok = await r.json();
  const idToken = String(tok.id_token ?? '');
  const claims = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString());
  const issuers = new Set([`${kcPublic()}/realms/${REALM}`, `${kcInternal()}/realms/${REALM}`]);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!issuers.has(claims.iss)) throw new Error('Sign-in answer came from the wrong issuer');
  if (!aud.includes(CLIENT)) throw new Error('Sign-in answer was not meant for MotoNav');
  if (typeof claims.exp !== 'number' || claims.exp * 1000 < Date.now()) throw new Error('Sign-in answer expired');
  if (claims.nonce !== p.nonce) throw new Error('Sign-in answer did not match this attempt');
  if (typeof claims.sub !== 'string' || !claims.sub) throw new Error('Sign-in answer names no person');
  // The rider's roles for this app (admin), from the access token, which came straight from Keycloak.
  let roles: string[] = [];
  try {
    const access = JSON.parse(Buffer.from(String(tok.access_token ?? '').split('.')[1] ?? '', 'base64url').toString());
    const list = access?.resource_access?.[CLIENT]?.roles;
    if (Array.isArray(list)) roles = list.filter((x: unknown) => typeof x === 'string');
  } catch {
    /* no roles */
  }
  return { claims, idToken, roles };
}

export function logoutUrl(idToken: string | null) {
  const url = new URL(`${realmUrl(kcPublic())}/logout`);
  url.search = new URLSearchParams({ client_id: CLIENT, post_logout_redirect_uri: `${appUrl()}/`, ...(idToken ? { id_token_hint: idToken } : {}) }).toString();
  return url.toString();
}
