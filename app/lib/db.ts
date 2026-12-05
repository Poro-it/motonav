// Postgres: users, sign-in sessions and each rider's saved places and routes.
// The tables are created on first use, so a new install needs only DATABASE_URL.
import { Pool, type QueryResultRow } from 'pg';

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
CREATE TABLE IF NOT EXISTS invite_joins (
  code text NOT NULL REFERENCES invite_links(code) ON DELETE CASCADE,
  email text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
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
`;

let pool: Pool | null = null;
let ready: Promise<unknown> | null = null;

export const hasDatabase = () => !!process.env.DATABASE_URL;

export async function q<T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []) {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  pool ??= new Pool({ connectionString: process.env.DATABASE_URL, max: 10, idleTimeoutMillis: 30000 });
  ready ??= pool.query(SCHEMA).catch((e) => {
    ready = null; // try again on the next request rather than staying broken
    throw e;
  });
  await ready;
  return pool.query<T>(text, params);
}
