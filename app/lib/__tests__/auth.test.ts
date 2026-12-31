import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPending, safeNext, startLogin } from '../oidc';
import { authOn } from '../session';
import { riderLevel } from '../mapAccess';

describe('safeNext', () => {
  it('keeps a path on this site', () => {
    expect(safeNext('/app')).toBe('/app');
    expect(safeNext('/join/abc?x=1')).toBe('/join/abc?x=1');
  });
  it('sends anything else to the app', () => {
    for (const bad of [null, '', 'https://evil.example', '//evil.example', '/\\evil.example', 'app', 'javascript:alert(1)'])
      expect(safeNext(bad)).toBe('/app');
  });
});

describe('sign-in state cookie', () => {
  beforeEach(() => {
    vi.stubEnv('AUTH_SECRET', 'test-secret-that-is-long-enough-1234567890');
    vi.stubEnv('KEYCLOAK_PUBLIC_URL', 'https://id.example/');
    vi.stubEnv('APP_URL', 'https://app.example');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('builds a PKCE sign-in address that matches the sealed state', () => {
    const { url, cookie } = startLogin('/app/saved');
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe('https://id.example/realms/motonav/protocol/openid-connect/auth');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('redirect_uri')).toBe('https://app.example/api/auth/callback');
    const p = openPending(cookie);
    expect(p).not.toBeNull();
    expect(p!.state).toBe(u.searchParams.get('state'));
    expect(p!.nonce).toBe(u.searchParams.get('nonce'));
    expect(p!.next).toBe('/app/saved');
    expect(u.searchParams.get('code_challenge')).not.toBe(p!.verifier);
  });

  it('never returns to another site after sign-in', () => {
    expect(openPending(startLogin('//evil.example').cookie)!.next).toBe('/app');
  });

  it('refuses a cookie that was changed, cut, or is missing', () => {
    const { cookie } = startLogin('/app');
    const [body, mac] = cookie.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), next: '/admin' })).toString('base64url');
    expect(openPending(`${forged}.${mac}`)).toBeNull();
    expect(openPending(body)).toBeNull();
    expect(openPending(`${body}.`)).toBeNull();
    expect(openPending(undefined)).toBeNull();
    expect(openPending('')).toBeNull();
  });

  it('refuses a cookie sealed with another secret', () => {
    const { cookie } = startLogin('/app');
    vi.stubEnv('AUTH_SECRET', 'another-secret-that-is-long-enough-0987654321');
    expect(openPending(cookie)).toBeNull();
  });

  it('runs out after 10 minutes', () => {
    vi.useFakeTimers();
    const { cookie } = startLogin('/app');
    vi.advanceTimersByTime(9 * 60_000);
    expect(openPending(cookie)).not.toBeNull();
    vi.advanceTimersByTime(2 * 60_000);
    expect(openPending(cookie)).toBeNull();
  });

  it('will not run with a short secret', () => {
    vi.stubEnv('AUTH_SECRET', 'short');
    expect(() => startLogin('/app')).toThrow(/AUTH_SECRET/);
  });
});

describe('authOn and riderLevel', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is always on in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(authOn()).toBe(true);
  });

  it('is off in development without a database, or with AUTH_DISABLED=1', () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('DATABASE_URL', '');
    expect(authOn()).toBe(false);
    vi.stubEnv('DATABASE_URL', 'postgres://nowhere.invalid/x');
    vi.stubEnv('AUTH_DISABLED', '1');
    expect(authOn()).toBe(false);
    vi.stubEnv('AUTH_DISABLED', '');
    expect(authOn()).toBe(true);
  });

  it('gives the map level from the rider when sign-in is on', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(riderLevel({ admin: true })).toBe('admin');
    expect(riderLevel({ admin: false, early: true })).toBe('early');
    expect(riderLevel({ admin: false })).toBe('public');
  });

  it('gives the local rider every map when sign-in is off', () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('DATABASE_URL', '');
    expect(riderLevel({ admin: false })).toBe('admin');
  });
});
