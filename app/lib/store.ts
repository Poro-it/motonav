// Saved routes and places, kept on the server so the phone, the PC and the
// MCP all see the same list. One rider for now: there are no accounts yet, so
// this must not be exposed to the internet without sign-in in front of it.
//
// Layout under user-data/:
//   favorites.json        places, and a summary line per saved route
//   routes/<id>.json      one full saved route (the line is ~100 KB)
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SavedPlace, SavedRoute } from './favorites';
import { q, tx, type Tx } from './db';
import type { User } from './session';

const DIR = join(process.cwd(), 'user-data');
const INDEX = join(DIR, 'favorites.json');
const ROUTES = join(DIR, 'routes');
const MAX_ROUTES = 500;
const MAX_PLACES = 2000;
const ID = /^[a-z0-9]{6,24}$/;

export type RouteSummary = Pick<SavedRoute, 'id' | 'name' | 'savedAt' | 'mode'> & { km: number; hours: number };
type Index = { places: SavedPlace[]; routes: RouteSummary[] };

function readIndex(): Index {
  try {
    const v = JSON.parse(readFileSync(INDEX, 'utf8'));
    return { places: Array.isArray(v.places) ? v.places : [], routes: Array.isArray(v.routes) ? v.routes : [] };
  } catch {
    return { places: [], routes: [] };
  }
}

// Write to a temporary file and rename, so a crash never leaves half a file.
function writeJson(path: string, value: unknown) {
  mkdirSync(ROUTES, { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, path);
}

export const validId = (id: unknown): id is string => typeof id === 'string' && ID.test(id);

export function listFavorites(): Index {
  return readIndex();
}

export function getRoute(id: string): SavedRoute | null {
  if (!validId(id)) return null;
  try {
    return JSON.parse(readFileSync(join(ROUTES, `${id}.json`), 'utf8'));
  } catch {
    return null;
  }
}

export function saveRoute(route: SavedRoute): Index | { error: string } {
  if (!validId(route.id)) return { error: 'Bad id' };
  const index = readIndex();
  const others = index.routes.filter((r) => r.id !== route.id);
  if (others.length >= MAX_ROUTES) return { error: `Limit of ${MAX_ROUTES} saved routes reached. Delete one first.` };
  writeJson(join(ROUTES, `${route.id}.json`), route);
  index.routes = [
    { id: route.id, name: route.name, savedAt: route.savedAt, mode: route.mode, km: route.route.km, hours: route.route.hours },
    ...others,
  ];
  writeJson(INDEX, index);
  return index;
}

export function savePlace(place: SavedPlace): Index | { error: string } {
  if (!validId(place.id)) return { error: 'Bad id' };
  const index = readIndex();
  const others = index.places.filter((p) => p.id !== place.id);
  if (others.length >= MAX_PLACES) return { error: `Limit of ${MAX_PLACES} saved places reached. Delete one first.` };
  index.places = [place, ...others];
  writeJson(INDEX, index);
  return index;
}

export function deleteFavorite(type: 'route' | 'place', id: string): Index {
  const index = readIndex();
  if (!validId(id)) return index;
  if (type === 'route') {
    index.routes = index.routes.filter((r) => r.id !== id);
    const file = join(ROUTES, `${id}.json`);
    if (existsSync(file)) rmSync(file);
  } else {
    index.places = index.places.filter((p) => p.id !== id);
  }
  writeJson(INDEX, index);
  return index;
}

// --- per rider ---
// A signed-in rider's list lives in Postgres. The one local rider of an
// install without sign-in keeps the files above.

const isLocal = (u: User) => u.id === 'local';

export async function listFor(u: User): Promise<Index> {
  if (isLocal(u)) return listFavorites();
  const [places, routes] = await Promise.all([
    q<{ body: SavedPlace }>(`SELECT body FROM places WHERE user_id = $1 ORDER BY saved_at DESC`, [u.id]),
    q<{ summary: RouteSummary }>(`SELECT summary FROM routes WHERE user_id = $1 ORDER BY saved_at DESC`, [u.id]),
  ]);
  return { places: places.rows.map((r) => r.body), routes: routes.rows.map((r) => r.summary) };
}

export async function getRouteFor(u: User, id: string): Promise<SavedRoute | null> {
  if (isLocal(u)) return getRoute(id);
  if (!validId(id)) return null;
  const body = (await q<{ body: unknown }>(`SELECT body FROM routes WHERE user_id = $1 AND id = $2`, [u.id, id])).rows[0]?.body;
  return looksLikeRoute(body) ? body : null;
}

// What is read back from the database is checked for the parts the app cannot do without
// (the POST in api/favorites rebuilt it field by field when it was saved, but rows outlive code).
function looksLikeRoute(v: unknown): v is SavedRoute {
  if (!v || typeof v !== 'object') return false;
  const r = v as Partial<SavedRoute>;
  const c = r.route?.coords;
  return typeof r.id === 'string' && (r.mode === 'ab' || r.mode === 'round') && Array.isArray(r.start) && Array.isArray(c) && c.length >= 2 && Array.isArray(c[0]);
}

// The count and the write in one transaction, with the rider's own row locked: two saves at the same
// moment are taken one after the other, so neither can slip past the limit.
async function underLimit(u: User, table: 'routes' | 'places', id: string, max: number, write: (t: Tx) => Promise<unknown>) {
  return tx(async (t) => {
    await t(`SELECT 1 FROM users WHERE id = $1 FOR UPDATE`, [u.id]);
    const n = +(await t<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE user_id = $1 AND id <> $2`, [u.id, id])).rows[0].n;
    if (n >= max) return false;
    await write(t);
    return true;
  });
}

export async function saveRouteFor(u: User, route: SavedRoute): Promise<Index | { error: string }> {
  if (isLocal(u)) return saveRoute(route);
  if (!validId(route.id)) return { error: 'Bad id' };
  const summary: RouteSummary = { id: route.id, name: route.name, savedAt: route.savedAt, mode: route.mode, km: route.route.km, hours: route.route.hours };
  const saved = await underLimit(u, 'routes', route.id, MAX_ROUTES, (t) =>
    t(
      `INSERT INTO routes (user_id, id, summary, body) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, id) DO UPDATE SET summary = EXCLUDED.summary, body = EXCLUDED.body, saved_at = now()`,
      [u.id, route.id, JSON.stringify(summary), JSON.stringify(route)],
    ),
  );
  if (!saved) return { error: `Limit of ${MAX_ROUTES} saved routes reached. Delete one first.` };
  return listFor(u);
}

export async function savePlaceFor(u: User, place: SavedPlace): Promise<Index | { error: string }> {
  if (isLocal(u)) return savePlace(place);
  if (!validId(place.id)) return { error: 'Bad id' };
  const saved = await underLimit(u, 'places', place.id, MAX_PLACES, (t) =>
    t(`INSERT INTO places (user_id, id, body) VALUES ($1, $2, $3) ON CONFLICT (user_id, id) DO UPDATE SET body = EXCLUDED.body, saved_at = now()`, [
      u.id,
      place.id,
      JSON.stringify(place),
    ]),
  );
  if (!saved) return { error: `Limit of ${MAX_PLACES} saved places reached. Delete one first.` };
  return listFor(u);
}

export async function deleteFor(u: User, type: 'route' | 'place', id: string): Promise<Index> {
  if (isLocal(u)) return deleteFavorite(type, id);
  if (validId(id)) await q(`DELETE FROM ${type === 'route' ? 'routes' : 'places'} WHERE user_id = $1 AND id = $2`, [u.id, id]);
  return listFor(u);
}

// The list kept in files before there were accounts goes to the first rider
// who signs in on this install, once. Later riders start empty.
export async function adoptFiles(userId: string) {
  const others = +(await q<{ n: string }>(`SELECT count(*) AS n FROM users WHERE id <> $1`, [userId])).rows[0].n;
  const mine = +(await q<{ n: string }>(`SELECT (SELECT count(*) FROM routes WHERE user_id = $1) + (SELECT count(*) FROM places WHERE user_id = $1) AS n`, [userId])).rows[0].n;
  if (others || mine) return;
  const u: User = { id: userId, email: '', name: '', sub: '', admin: false };
  const index = readIndex();
  for (const p of index.places.slice().reverse()) await savePlaceFor(u, p);
  for (const s of index.routes.slice().reverse()) {
    const r = getRoute(s.id);
    if (r) await saveRouteFor(u, r);
  }
}

// --- the ride in progress: one per rider, to be continued later ---

const RIDE = join(DIR, 'ride.json');
type KeptRide = { line: unknown; progress: unknown };

export async function getRideFor(u: User): Promise<KeptRide | null> {
  if (isLocal(u)) {
    try {
      return JSON.parse(readFileSync(RIDE, 'utf8'));
    } catch {
      return null;
    }
  }
  return (await q<KeptRide>(`SELECT line, progress FROM rides WHERE user_id = $1`, [u.id])).rows[0] ?? null;
}

// `line` is left out when only the progress moved; then there must be a ride already.
export async function saveRideFor(u: User, line: unknown, progress: unknown): Promise<boolean> {
  if (isLocal(u)) {
    const old = line ? null : await getRideFor(u);
    if (!line && !old) return false;
    writeJson(RIDE, { line: line ?? old!.line, progress });
    return true;
  }
  if (!line) return !!(await q(`UPDATE rides SET progress = $2, saved_at = now() WHERE user_id = $1`, [u.id, JSON.stringify(progress)])).rowCount;
  await q(
    `INSERT INTO rides (user_id, line, progress) VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE SET line = EXCLUDED.line, progress = EXCLUDED.progress, saved_at = now()`,
    [u.id, JSON.stringify(line), JSON.stringify(progress)],
  );
  return true;
}

export async function dropRideFor(u: User) {
  if (isLocal(u)) rmSync(RIDE, { force: true });
  else await q(`DELETE FROM rides WHERE user_id = $1`, [u.id]);
}

// --- recorded rides: where the rider really went, to be played back ---

const LOGS = join(DIR, 'recordings');
const MAX_RECORDINGS = 300;
type Recorded = { id: string } & Record<string, unknown>;
const summaryOf = ({ pts: _pts, ...rest }: Recorded & { pts?: unknown }) => rest;

export async function listRecordingsFor(u: User): Promise<Recorded[]> {
  if (isLocal(u)) {
    try {
      return JSON.parse(readFileSync(join(LOGS, 'index.json'), 'utf8'));
    } catch {
      return [];
    }
  }
  return (await q<{ summary: Recorded }>(`SELECT summary FROM recordings WHERE user_id = $1 ORDER BY saved_at DESC`, [u.id])).rows.map((r) => r.summary);
}

export async function getRecordingFor(u: User, id: string): Promise<Recorded | null> {
  if (!validId(id)) return null;
  if (isLocal(u)) {
    try {
      return JSON.parse(readFileSync(join(LOGS, `${id}.json`), 'utf8'));
    } catch {
      return null;
    }
  }
  return (await q<{ body: Recorded }>(`SELECT body FROM recordings WHERE user_id = $1 AND id = $2`, [u.id, id])).rows[0]?.body ?? null;
}

export async function saveRecordingFor(u: User, rec: Recorded): Promise<{ ok: true } | { error: string }> {
  if (!validId(rec.id)) return { error: 'Bad id' };
  const full = `Limit of ${MAX_RECORDINGS} recorded rides reached. Delete one first.`;
  if (isLocal(u)) {
    const others = (await listRecordingsFor(u)).filter((r) => r.id !== rec.id);
    if (others.length >= MAX_RECORDINGS) return { error: full };
    mkdirSync(LOGS, { recursive: true });
    writeJson(join(LOGS, `${rec.id}.json`), rec);
    writeJson(join(LOGS, 'index.json'), [summaryOf(rec), ...others]);
    return { ok: true };
  }
  const count = +(await q<{ n: string }>(`SELECT count(*) AS n FROM recordings WHERE user_id = $1 AND id <> $2`, [u.id, rec.id])).rows[0].n;
  if (count >= MAX_RECORDINGS) return { error: full };
  await q(
    `INSERT INTO recordings (user_id, id, summary, body) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, id) DO UPDATE SET summary = EXCLUDED.summary, body = EXCLUDED.body`,
    [u.id, rec.id, JSON.stringify(summaryOf(rec)), JSON.stringify(rec)],
  );
  return { ok: true };
}

// Every recorded ride's line and start, for the rider's ridden roads (lib/ridden.ts).
// A planned route marked as ridden counts too, until the rider unticks it (counted: false).
export async function recordingLinesFor(u: User): Promise<{ id: string; startedAt: string; pts: number[] }[]> {
  if (isLocal(u)) {
    const out: { id: string; startedAt: string; pts: number[] }[] = [];
    for (const r of (await listRecordingsFor(u)).filter((x) => x.counted !== false)) {
      const rec = await getRecordingFor(u, r.id);
      if (rec && Array.isArray(rec.pts)) out.push({ id: r.id, startedAt: String(rec.startedAt ?? ''), pts: rec.pts as number[] });
    }
    return out;
  }
  return (
    await q<{ id: string; started: string; pts: number[] }>(`SELECT id, body->>'startedAt' AS started, body->'pts' AS pts FROM recordings WHERE user_id = $1 AND coalesce(summary->>'counted', 'true') <> 'false'`, [u.id])
  ).rows.map((r) => ({ id: r.id, startedAt: r.started ?? '', pts: r.pts }));
}

// A planned route kept as ridden: counted in the ridden roads or not (the rider's tick).
export async function setRecordingCountedFor(u: User, id: string, counted: boolean): Promise<boolean> {
  if (!validId(id)) return false;
  if (isLocal(u)) {
    const rec = await getRecordingFor(u, id);
    if (!rec?.planned) return false;
    const next = { ...rec, counted };
    writeJson(join(LOGS, `${id}.json`), next);
    writeJson(join(LOGS, 'index.json'), (await listRecordingsFor(u)).map((r) => (r.id === id ? summaryOf(next) : r)));
    return true;
  }
  const r = await q(
    `UPDATE recordings SET summary = jsonb_set(summary, '{counted}', to_jsonb($3::boolean)), body = jsonb_set(body, '{counted}', to_jsonb($3::boolean))
     WHERE user_id = $1 AND id = $2 AND summary->>'planned' = 'true'`,
    [u.id, id, counted],
  );
  return !!r.rowCount;
}

export async function dropRecordingFor(u: User, id: string) {
  if (!validId(id)) return;
  if (isLocal(u)) {
    rmSync(join(LOGS, `${id}.json`), { force: true });
    const rest = (await listRecordingsFor(u)).filter((r) => r.id !== id);
    if (existsSync(LOGS)) writeJson(join(LOGS, 'index.json'), rest);
  } else await q(`DELETE FROM recordings WHERE user_id = $1 AND id = $2`, [u.id, id]);
}
