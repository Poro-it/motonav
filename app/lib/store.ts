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
import { q } from './db';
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
  return (await q<{ body: SavedRoute }>(`SELECT body FROM routes WHERE user_id = $1 AND id = $2`, [u.id, id])).rows[0]?.body ?? null;
}

export async function saveRouteFor(u: User, route: SavedRoute): Promise<Index | { error: string }> {
  if (isLocal(u)) return saveRoute(route);
  if (!validId(route.id)) return { error: 'Bad id' };
  const count = +(await q<{ n: string }>(`SELECT count(*) AS n FROM routes WHERE user_id = $1 AND id <> $2`, [u.id, route.id])).rows[0].n;
  if (count >= MAX_ROUTES) return { error: `Limit of ${MAX_ROUTES} saved routes reached. Delete one first.` };
  const summary: RouteSummary = { id: route.id, name: route.name, savedAt: route.savedAt, mode: route.mode, km: route.route.km, hours: route.route.hours };
  await q(
    `INSERT INTO routes (user_id, id, summary, body) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, id) DO UPDATE SET summary = EXCLUDED.summary, body = EXCLUDED.body, saved_at = now()`,
    [u.id, route.id, JSON.stringify(summary), JSON.stringify(route)],
  );
  return listFor(u);
}

export async function savePlaceFor(u: User, place: SavedPlace): Promise<Index | { error: string }> {
  if (isLocal(u)) return savePlace(place);
  if (!validId(place.id)) return { error: 'Bad id' };
  const count = +(await q<{ n: string }>(`SELECT count(*) AS n FROM places WHERE user_id = $1 AND id <> $2`, [u.id, place.id])).rows[0].n;
  if (count >= MAX_PLACES) return { error: `Limit of ${MAX_PLACES} saved places reached. Delete one first.` };
  await q(
    `INSERT INTO places (user_id, id, body) VALUES ($1, $2, $3) ON CONFLICT (user_id, id) DO UPDATE SET body = EXCLUDED.body, saved_at = now()`,
    [u.id, place.id, JSON.stringify(place)],
  );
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
