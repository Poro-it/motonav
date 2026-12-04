// Sets up Keycloak for MotoNav: the realm, the app's client, and optionally a rider.
// Safe to run again: it updates what is there.
//
//   node --env-file=.env.local scripts/keycloak-setup.mjs
//   node --env-file=.env.local scripts/keycloak-setup.mjs invite rider@example.com "Rider Name"
//   node --env-file=.env.local scripts/keycloak-setup.mjs admin rider@example.com
//
// Needs AUTH_SECRET, APP_URL, KEYCLOAK_URL and the Keycloak admin login
// (KEYCLOAK_ADMIN, KEYCLOAK_ADMIN_PASSWORD). On the server the admin address is
// reachable only through an SSH tunnel, as with Burohub.
//
// An invited rider gets a one-time password, printed here, and must choose
// their own at first sign-in. Registration by strangers stays off.
import { createHmac, randomBytes } from 'node:crypto';

const need = (k) => process.env[k] || (console.error(`${k} is not set`), process.exit(1));
const KC = need('KEYCLOAK_URL').replace(/\/$/, '');
const APP = need('APP_URL').replace(/\/$/, '');
const SECRET = need('AUTH_SECRET');
const REALM = 'motonav';
const CLIENT = 'motonav';
const clientSecret = createHmac('sha256', SECRET).update('kc-client:' + REALM).digest('base64url');

const tok = await (
  await fetch(`${KC}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: need('KEYCLOAK_ADMIN'), password: need('KEYCLOAK_ADMIN_PASSWORD') }),
  })
).json();
if (!tok.access_token) (console.error('Keycloak refused the admin login'), process.exit(1));
const api = async (method, path, body) => {
  const r = await fetch(`${KC}/admin${path}`, { method, headers: { Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  if (!r.ok && r.status !== 409) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  return r.status === 204 || r.status === 201 || r.status === 409 ? null : r.json();
};

const realm = {
  realm: REALM,
  enabled: true,
  displayName: 'MotoNav',
  registrationAllowed: false, // invite only
  loginWithEmailAllowed: true,
  registrationEmailAsUsername: true,
  resetPasswordAllowed: true,
  rememberMe: true,
  bruteForceProtected: true,
  failureFactor: 8,
  sslRequired: 'external',
  passwordPolicy: 'length(10)',
  ssoSessionIdleTimeout: 60 * 60 * 24 * 14,
  ssoSessionMaxLifespan: 60 * 60 * 24 * 30,
};
// With a mail server set (SMTP_HOST...), Keycloak sends password-reset and invitation mail,
// and a rider whose address nobody has checked must confirm it at first sign-in.
if (process.env.SMTP_HOST) {
  realm.smtpServer = {
    host: process.env.SMTP_HOST,
    port: process.env.SMTP_PORT || '587',
    starttls: 'true',
    auth: 'true',
    user: need('SMTP_USER'),
    password: need('SMTP_PASS'),
    from: need('SMTP_FROM'),
    fromDisplayName: 'MotoNav',
  };
  realm.verifyEmail = true;
}
// Our own sign-in theme (keycloak-theme/motonav), when the server has it installed: its info page goes on to the app.
if (process.env.LOGIN_THEME) realm.loginTheme = process.env.LOGIN_THEME;
await api('POST', '/realms', realm);
await api('PUT', `/realms/${REALM}`, realm);

const client = {
  clientId: CLIENT,
  name: 'MotoNav',
  enabled: true,
  publicClient: false,
  secret: clientSecret,
  standardFlowEnabled: true,
  directAccessGrantsEnabled: false,
  serviceAccountsEnabled: true, // the app's own login to Keycloak, for the admin screen
  // where Keycloak's own pages send a rider on: after confirming an email address, 'back to the application'
  rootUrl: APP,
  baseUrl: `${APP}/app`,
  redirectUris: [`${APP}/api/auth/callback`, `${APP}/app`], // /app: where an invitation mail's link ends
  webOrigins: [APP],
  attributes: { 'pkce.code.challenge.method': 'S256', 'post.logout.redirect.uris': `${APP}/` },
};
await api('POST', `/realms/${REALM}/clients`, client);
const [found] = await api('GET', `/realms/${REALM}/clients?clientId=${CLIENT}`);
await api('PUT', `/realms/${REALM}/clients/${found.id}`, { ...client, id: found.id });
// The admin screen: a role riders can hold, and rights for the app itself over this realm's users.
await api('POST', `/realms/${REALM}/clients/${found.id}/roles`, { name: 'admin', description: 'May invite and remove riders' });
const sa = await api('GET', `/realms/${REALM}/clients/${found.id}/service-account-user`);
const [rm] = await api('GET', `/realms/${REALM}/clients?clientId=realm-management`);
const rights = (await api('GET', `/realms/${REALM}/clients/${rm.id}/roles`)).filter((r) => ['manage-users', 'view-users', 'query-users', 'view-clients'].includes(r.name));
await api('POST', `/realms/${REALM}/users/${sa.id}/role-mappings/clients/${rm.id}`, rights);
console.log(`realm "${REALM}" and client "${CLIENT}" are set for ${APP}`);

// node scripts/keycloak-setup.mjs admin rider@example.com  -> that rider may use the admin screen (from their next sign-in)
if (process.argv[2] === 'admin') {
  const email = (process.argv[3] || '').toLowerCase();
  const [user] = await api('GET', `/realms/${REALM}/users?email=${encodeURIComponent(email)}&exact=true`);
  if (!user) (console.error(`no rider with the address ${email}`), process.exit(1));
  const role = await api('GET', `/realms/${REALM}/clients/${found.id}/roles/admin`);
  await api('POST', `/realms/${REALM}/users/${user.id}/role-mappings/clients/${found.id}`, [role]);
  console.log(`${email} is now an admin (from their next sign-in)`);
}

if (process.argv[2] === 'invite') {
  const email = (process.argv[3] || '').toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) (console.error('usage: invite <email> ["Name"]'), process.exit(1));
  const [first, ...rest] = (process.argv[4] || '').split(' ');
  const password = process.env.INVITE_PASSWORD || randomBytes(9).toString('base64url');
  await api('POST', `/realms/${REALM}/users`, {
    username: email, email, emailVerified: true, enabled: true, firstName: first || '', lastName: rest.join(' '),
    credentials: [{ type: 'password', value: password, temporary: !process.env.INVITE_PASSWORD }],
  });
  console.log(`invited ${email}. One-time password: ${password}`);
}
