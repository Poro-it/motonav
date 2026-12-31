// Postgres: users, sign-in sessions and each rider's saved places and routes.
// The tables are created on first use, so a new install needs only DATABASE_URL.
//
// The schema is a numbered list of steps (MIGRATIONS below). Each database
// notes in schema_version which steps it has had, and gets only the ones it
// has not. A change to the schema is a NEW step at the end of the list; a step
// that has run anywhere is never edited, because it will not run there again.
import { Pool, type PoolClient, type QueryResultRow } from 'pg';

// Step 1: everything up to 2026-12-13, written so it can run on a database
// that already has some or all of it (it ran at every start before there were steps).
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sub text NOT NULL UNIQUE,            -- the person's id in Keycloak
  email text NOT NULL,
  name text NOT NULL DEFAULT '',
  created timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS admin boolean NOT NULL DEFAULT false;  -- from Keycloak's role, refreshed at every sign-in
CREATE TABLE IF NOT EXISTS sessions (
  id text PRIMARY KEY,                 -- SHA-256 of the cookie's token; the token itself is never stored
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id_token text,                       -- handed back to Keycloak at sign-out
  expires timestamptz NOT NULL,
  created timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
-- when the account was last looked up in Keycloak (still switched on, still an admin): lib/session.ts
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS checked timestamptz NOT NULL DEFAULT now();
-- What admins did to riders and invite links, and when. Kept a year.
CREATE TABLE IF NOT EXISTS admin_log (
  at timestamptz NOT NULL DEFAULT now(),
  by_email text NOT NULL,
  action text NOT NULL,
  target text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS admin_log_at ON admin_log(at);
-- Bugs and wishes from the Feedback button. When the rider's account goes, the text stays and the sender is blanked.
CREATE TABLE IF NOT EXISTS feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL,                  -- bug | feature
  text text NOT NULL,
  from_email text NOT NULL DEFAULT '',
  page text NOT NULL DEFAULT '',       -- what the rider was doing: planning, riding, ...
  browser text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'new'   -- new | doing | done | closed
);
-- Invite links: one link, many riders, up to a number and a date.
CREATE TABLE IF NOT EXISTS invite_links (
  code text PRIMARY KEY,
  label text NOT NULL DEFAULT '',
  max_uses int NOT NULL,
  used int NOT NULL DEFAULT 0,
  expires timestamptz NOT NULL,
  revoked boolean NOT NULL DEFAULT false,
  created_by text NOT NULL DEFAULT '',
  created timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE invite_links ADD COLUMN IF NOT EXISTS early boolean NOT NULL DEFAULT false;  -- no longer used: the level is the rider's own (rider_levels)
-- Who may use each country's map: public | early | admin. A country without a row is as lib/mapAccess.ts lists it.
CREATE TABLE IF NOT EXISTS map_access (
  country text PRIMARY KEY,
  level text NOT NULL,
  set_by text NOT NULL DEFAULT '',
  set_at timestamptz NOT NULL DEFAULT now()
);
-- A rider's own level, set by an admin on the Bikers tab. No row: the default level (the maps open to everyone).
-- Filed under the email, so it can be set before the rider's first sign-in. Admin is not here: that is the role in Keycloak.
CREATE TABLE IF NOT EXISTS rider_levels (
  email text PRIMARY KEY,              -- lower case
  early boolean NOT NULL DEFAULT false,
  set_by text NOT NULL DEFAULT '',
  set_at timestamptz NOT NULL DEFAULT now()
);
-- A rider an admin removed: the account is switched off at once and deleted for good 14 days later,
-- so a mistake can be undone (lib/keycloakAdmin.ts). A rider who removes their own account goes at once and has no row here.
CREATE TABLE IF NOT EXISTS removed_riders (
  sub text PRIMARY KEY,                -- the person's id in Keycloak
  email text NOT NULL DEFAULT '',
  removed_by text NOT NULL DEFAULT '',
  removed_at timestamptz NOT NULL DEFAULT now()
);
-- The waiting list: someone opened an invite link that had run out and left their address for the next place.
CREATE TABLE IF NOT EXISTS waitlist (
  email text PRIMARY KEY,              -- lower case
  name text NOT NULL DEFAULT '',
  code text NOT NULL DEFAULT '',       -- the link they came by
  at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS invite_joins (
  code text NOT NULL REFERENCES invite_links(code) ON DELETE CASCADE,
  email text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
-- Early access used to follow the invite link. Carried over once to the riders who had it; the links are then cleared, so it never runs twice.
INSERT INTO rider_levels (email, early, set_by)
  SELECT DISTINCT lower(j.email), true, 'early access link' FROM invite_joins j JOIN invite_links l ON l.code = j.code WHERE l.early
  ON CONFLICT (email) DO NOTHING;
UPDATE invite_links SET early = false WHERE early;
-- Visit statistics, our own (no outside service, nothing kept in the browser). A row per page view or event.
-- No IP address and no full User-Agent is stored. The visitor column is a hash that changes every day (stat_salts),
-- so the same person is a new visitor tomorrow and a hash can never be traced back.
CREATE TABLE IF NOT EXISTS site_hits (
  at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL,                  -- view | event
  pid text NOT NULL DEFAULT '',        -- the page view's own id, so its time in view can be added when the page is left
  visitor text NOT NULL,
  session text NOT NULL,
  path text NOT NULL DEFAULT '',       -- the page, or the event's name
  source text NOT NULL DEFAULT '',     -- where the visit came from: a site, or utm_source; '' when direct
  lang text NOT NULL DEFAULT '',
  device text NOT NULL DEFAULT '',     -- phone | tablet | computer
  browser text NOT NULL DEFAULT '',
  os text NOT NULL DEFAULT '',
  ms int NOT NULL DEFAULT 0            -- time the page was really in view
);
CREATE INDEX IF NOT EXISTS site_hits_at ON site_hits (at);
CREATE INDEX IF NOT EXISTS site_hits_pid ON site_hits (pid) WHERE pid <> '';
CREATE TABLE IF NOT EXISTS stat_salts (day date PRIMARY KEY, salt text NOT NULL);
CREATE TABLE IF NOT EXISTS places (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id text NOT NULL,
  body jsonb NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);
-- Friends and group rides (lib/group.ts). A friendship is one row, the smaller id first.
CREATE TABLE IF NOT EXISTS friends (
  a uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  b uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  since timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (a, b)
);
-- A rider asked another to be friends by email; it waits until the other answers.
CREATE TABLE IF NOT EXISTS friend_asks (
  from_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (from_id, to_id)
);
-- The code inside a rider's friend QR: good for a short while, for whoever scans it.
CREATE TABLE IF NOT EXISTS friend_codes (
  code text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires timestamptz NOT NULL
);
-- A group ride: who leads it and the route the leader shared. Positions are never stored: they live in memory only.
CREATE TABLE IF NOT EXISTS group_rides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  leader uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  route jsonb,
  started timestamptz NOT NULL DEFAULT now(),
  ended timestamptz
);
CREATE TABLE IF NOT EXISTS group_members (
  ride uuid NOT NULL REFERENCES group_rides(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state text NOT NULL,                 -- asked | in | no | left
  PRIMARY KEY (ride, user_id)
);
-- A rider's follow link for one ride: whoever has it sees that rider (only that rider) on a map, without an account.
CREATE TABLE IF NOT EXISTS follow_links (
  code text PRIMARY KEY,
  ride uuid NOT NULL REFERENCES group_rides(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  made timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ride, user_id)
);
-- Crash alert. The person a rider wants told, and a suspected fall: where and when the phone felt it,
-- when the alarm goes out unless the rider answers (due), and when it went out (raised). A row lives a day at most.
CREATE TABLE IF NOT EXISTS emergency_contacts (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email text NOT NULL,
  made timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS falls (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(),
  due timestamptz NOT NULL,
  lon double precision NOT NULL,
  lat double precision NOT NULL,
  raised timestamptz
);
CREATE TABLE IF NOT EXISTS routes (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id text NOT NULL,
  summary jsonb NOT NULL,              -- the line shown in the saved list
  body jsonb NOT NULL,                 -- the whole saved route
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);
CREATE TABLE IF NOT EXISTS rides (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  line jsonb NOT NULL,                 -- the route being ridden
  progress jsonb NOT NULL,             -- how far along it the rider is
  saved_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS recordings (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id text NOT NULL,
  summary jsonb NOT NULL,              -- the line shown in the list of rides
  body jsonb NOT NULL,                 -- the whole recorded ride
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);
-- Long plans (lib/planJobs.ts): kept here so any copy of the app can answer for a plan another copy is working on.
CREATE TABLE IF NOT EXISTS plan_jobs (
  id text PRIMARY KEY,
  rider text NOT NULL,                 -- who asked: user id and map level
  key text NOT NULL,                   -- hash of what was asked
  started timestamptz NOT NULL DEFAULT now(),
  beat timestamptz NOT NULL DEFAULT now(),  -- the copy working on it says "still at it" every few seconds
  done timestamptz,
  status int,
  answer jsonb
);
CREATE INDEX IF NOT EXISTS plan_jobs_rider ON plan_jobs (rider, key);
`;

// Step 2: indexes for what is looked up often (audit ARCH-010, ARCH-012, ARCH-019).
const INDEXES = `
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions (expires);
CREATE INDEX IF NOT EXISTS users_email_lower ON users (lower(email));
CREATE INDEX IF NOT EXISTS feedback_from_at ON feedback (from_email, at);
CREATE INDEX IF NOT EXISTS feedback_at ON feedback (at);
ALTER TABLE invite_joins ADD COLUMN IF NOT EXISTS id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY;
CREATE INDEX IF NOT EXISTS invite_joins_code ON invite_joins (code);
CREATE INDEX IF NOT EXISTS invite_joins_email ON invite_joins (lower(email));
CREATE INDEX IF NOT EXISTS waitlist_code ON waitlist (code);
CREATE INDEX IF NOT EXISTS site_hits_kind_at ON site_hits (kind, at);
CREATE INDEX IF NOT EXISTS group_members_user ON group_members (user_id);
CREATE INDEX IF NOT EXISTS friends_b ON friends (b);
CREATE INDEX IF NOT EXISTS friend_asks_to ON friend_asks (to_id);
CREATE INDEX IF NOT EXISTS group_rides_leader ON group_rides (leader);
CREATE INDEX IF NOT EXISTS group_rides_open ON group_rides (started) WHERE ended IS NULL;
CREATE INDEX IF NOT EXISTS follow_links_user ON follow_links (user_id);
`;

// Step 3: the columns that take only a few fixed values say so (audit QUAL-008). NOT VALID: rows
// already there are not checked, so the step cannot fail on an old row; every new or changed row is.
const CHECKS = `
ALTER TABLE feedback ADD CONSTRAINT feedback_kind_ok CHECK (kind IN ('bug', 'feature')) NOT VALID;
ALTER TABLE feedback ADD CONSTRAINT feedback_status_ok CHECK (status IN ('new', 'doing', 'done', 'closed')) NOT VALID;
ALTER TABLE invite_links ADD CONSTRAINT invite_links_used_ok CHECK (used >= 0 AND used <= max_uses) NOT VALID;
ALTER TABLE site_hits ADD CONSTRAINT site_hits_kind_ok CHECK (kind IN ('view', 'missing', 'event')) NOT VALID;
ALTER TABLE map_access ADD CONSTRAINT map_access_level_ok CHECK (level IN ('public', 'early', 'admin')) NOT VALID;
ALTER TABLE group_members ADD CONSTRAINT group_members_state_ok CHECK (state IN ('asked', 'in', 'no', 'left')) NOT VALID;
`;

// Step 4: what several copies of the app must share (audit ARCH-017).
const SHARED = `
-- "too often" counts (lib/limit.ts), one per rider and action; gone two days after their window starts
CREATE TABLE IF NOT EXISTS rate_limits (
  key text PRIMARY KEY,
  n int NOT NULL,
  since timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limits_since ON rate_limits (since);
`;

// In order; the version of a database is the number of steps it has had. Add new steps at the end only.
const MIGRATIONS = [SCHEMA, INDEXES, CHECKS, SHARED];
export const SCHEMA_VERSION = MIGRATIONS.length;

let pool: Pool | null = null;
let ready: Promise<unknown> | null = null;

export const hasDatabase = () => !!process.env.DATABASE_URL;

// A request waits at most 5 s for a connection and 30 s for a query: a database that is down
// gives a quick error (and a 503 from the route), not a request hanging on the network timeout.
const getPool = () =>
  (pool ??= new Pool({ connectionString: process.env.DATABASE_URL, max: 10, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000, statement_timeout: 30000 }));

// Brings the database up to SCHEMA_VERSION. Several copies of the app may start at once:
// the lock lets one do the work, and the others then find nothing left to do.
// All steps run in one transaction, so a failed step leaves the database as it was.
export async function migrate() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('motonav-schema'))`);
    await c.query(`CREATE TABLE IF NOT EXISTS schema_version (version int PRIMARY KEY, applied timestamptz NOT NULL DEFAULT now())`);
    const at = (await c.query<{ v: number }>(`SELECT coalesce(max(version), 0)::int AS v FROM schema_version`)).rows[0].v;
    for (let v = at + 1; v <= MIGRATIONS.length; v++) {
      await c.query(MIGRATIONS[v - 1]);
      await c.query(`INSERT INTO schema_version (version) VALUES ($1)`, [v]);
    }
    await c.query('COMMIT');
    if (at < MIGRATIONS.length) console.log(`database schema: version ${at} -> ${MIGRATIONS.length}`);
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    console.error('database schema step failed:', e instanceof Error ? e.message : e);
    throw e;
  } finally {
    c.release();
  }
}

async function ensureReady() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  ready ??= migrate().catch((e) => {
    ready = null; // try again on the next request rather than staying broken
    throw e;
  });
  await ready;
}

export async function q<T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []) {
  await ensureReady();
  return getPool().query<T>(text, params);
}

// Several statements that must happen together, on one connection, in one transaction.
// `run` gets its own query function; anything it throws rolls the whole lot back.
export type Tx = <T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]) => Promise<{ rows: T[]; rowCount: number | null }>;
export async function tx<R>(run: (q: Tx) => Promise<R>): Promise<R> {
  await ensureReady();
  const c: PoolClient = await getPool().connect();
  try {
    await c.query('BEGIN');
    const out = await run((text, params = []) => c.query(text, params));
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
