// Friends and group rides.
//
// Friends: two riders pair once, by one scanning the other's QR code or by
// asking with the other's email address, which the other then accepts.
// Group ride: a rider (the leader) picks friends, they are asked and accept,
// and from then on everyone in the ride sees the others on the map.
//
// Positions are the sensitive part. They are sent only while a rider is in a
// group ride, shown only to that ride, and kept in memory only (lib/groupPos.ts):
// the latest one per rider, never in the database. One older than two
// minutes is shown as old, one older than half an hour is not shown, and all
// are forgotten when the ride ends. A restart of the app forgets them all;
// the phones send again within seconds.
import { randomBytes } from 'node:crypto';
import { fallenAmong } from './crash';
import { q, tx } from './db';
import { dropPos, endPos, positions, putPos } from './groupPos';
import type { User } from './session';

// On trial: admins only until it is opened (the one place that decides).
export const groupOpen = (user: User) => user.admin;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const validId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const pair = (x: string, y: string): [string, string] => (x < y ? [x, y] : [y, x]);
const shown = (name: string, email: string) => name || email.split('@')[0];
// a route line: at least two [lon, lat] points
const hasLine = (c: unknown) => Array.isArray(c) && c.length >= 2 && c.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));

// ---- friends ----
// A rider on hold after removal (removed_riders, 14 days) is left out of every list here: friends do not
// see their name, cannot ask them to ride, and cannot pair with them.
const NOT_REMOVED = `NOT EXISTS (SELECT 1 FROM removed_riders x WHERE x.sub = u.sub)`;
export type Friend = { id: string; name: string };
export async function friendsOf(me: string): Promise<Friend[]> {
  const r = await q<{ id: string; name: string; email: string }>(
    `SELECT u.id, u.name, u.email FROM friends f JOIN users u ON u.id = CASE WHEN f.a = $1 THEN f.b ELSE f.a END WHERE (f.a = $1 OR f.b = $1) AND ${NOT_REMOVED} ORDER BY lower(u.name), u.email`,
    [me],
  );
  return r.rows.map((x) => ({ id: x.id, name: shown(x.name, x.email) }));
}
export async function asksFor(me: string): Promise<Friend[]> {
  const r = await q<{ id: string; name: string; email: string }>(`SELECT u.id, u.name, u.email FROM friend_asks a JOIN users u ON u.id = a.from_id WHERE a.to_id = $1 AND ${NOT_REMOVED} ORDER BY a.at`, [me]);
  return r.rows.map((x) => ({ id: x.id, name: shown(x.name, x.email) }));
}
const FRIENDS_MAX = 200;
async function befriend(x: string, y: string) {
  const [a, b] = pair(x, y);
  await q(`INSERT INTO friends (a, b) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [a, b]);
  await q(`DELETE FROM friend_asks WHERE (from_id = $1 AND to_id = $2) OR (from_id = $2 AND to_id = $1)`, [x, y]);
}
const full = async (id: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM friends WHERE a = $1 OR b = $1`, [id])).rows[0].n >= FRIENDS_MAX;

// The code for a rider's QR: ten minutes, and a new one replaces the old.
export async function friendCode(me: string): Promise<string> {
  const code = randomBytes(15).toString('base64url');
  await q(`DELETE FROM friend_codes WHERE user_id = $1 OR expires < now()`, [me]);
  await q(`INSERT INTO friend_codes (code, user_id, expires) VALUES ($1, $2, now() + interval '10 minutes')`, [code, me]);
  return code;
}
// Whoever scans the code becomes a friend of the rider who showed it: showing it is the yes.
export async function pairByCode(me: string, code: unknown): Promise<{ name: string } | { error: string }> {
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{16,40}$/.test(code)) return { error: 'That code is not valid' };
  const r = await q<{ id: string; name: string; email: string }>(`SELECT u.id, u.name, u.email FROM friend_codes c JOIN users u ON u.id = c.user_id WHERE c.code = $1 AND c.expires > now() AND ${NOT_REMOVED}`, [code]);
  const other = r.rows[0];
  if (!other) return { error: 'That code has run out. Ask your friend to show a new one.' };
  if (other.id === me) return { error: 'That is your own code' };
  if ((await full(me)) || (await full(other.id))) return { error: 'The friends list is full' };
  await befriend(me, other.id);
  return { name: shown(other.name, other.email) };
}
// By email: the other rider sees the ask and answers. The answer here is the same
// whether or not the address has an account, so nobody can test addresses with it.
export async function askByEmail(me: string, email: string) {
  const r = await q<{ id: string }>(`SELECT u.id FROM users u WHERE lower(u.email) = $1 AND ${NOT_REMOVED}`, [email]);
  const to = r.rows[0]?.id;
  if (!to || to === me) return;
  if ((await q(`SELECT 1 FROM friend_asks WHERE from_id = $1`, [me])).rowCount! >= 20) return;
  // already asked the other way round: that is two yeses
  if ((await q(`SELECT 1 FROM friend_asks WHERE from_id = $1 AND to_id = $2`, [to, me])).rowCount) return void (await befriend(me, to));
  const [a, b] = pair(me, to);
  if ((await q(`SELECT 1 FROM friends WHERE a = $1 AND b = $2`, [a, b])).rowCount) return;
  await q(`INSERT INTO friend_asks (from_id, to_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [me, to]);
}
export async function answerAsk(me: string, from: string, yes: boolean) {
  const had = await q(`DELETE FROM friend_asks WHERE from_id = $1 AND to_id = $2`, [from, me]);
  if (had.rowCount && yes && !(await full(me))) await befriend(me, from);
}
export async function unfriend(me: string, other: string) {
  const [a, b] = pair(me, other);
  await q(`DELETE FROM friends WHERE a = $1 AND b = $2`, [a, b]);
  // no longer friends: neither stays in a ride the other leads
  await dropFrom(me, other);
  await dropFrom(other, me);
}
// Takes `who` out of the running ride that `leader` leads: their place, their position and their follow link.
async function dropFrom(leader: string, who: string): Promise<boolean> {
  if (leader === who) return false;
  const r = await q<{ ride: string }>(
    `UPDATE group_members m SET state = 'left' FROM group_rides g
      WHERE g.id = m.ride AND g.ended IS NULL AND g.leader = $1 AND m.user_id = $2 AND m.state IN ('in', 'asked') RETURNING m.ride`,
    [leader, who],
  );
  for (const { ride } of r.rows) {
    await q(`DELETE FROM follow_links WHERE ride = $1 AND user_id = $2`, [ride, who]);
    dropPos(ride, who);
  }
  return !!r.rowCount;
}
// The leader takes a rider out of the ride. They can be asked again.
export const removeFromRide = (leader: string, who: string) => dropFrom(leader, who);

// ---- group rides ----
const STALE_MS = 120_000;
const RIDE_HOURS = 30; // longer than the longest day ride we plan (an Iron Butt day is 24 h)
const MEMBERS_MAX = 30;

// `fallen`: this rider's crash alarm is out (seconds since, and where the phone felt the impact)
export type Member = { id: string; name: string; state: 'asked' | 'in' | 'no' | 'left'; leader: boolean; fallen?: { ago: number; lon: number; lat: number }; pos: { lon: number; lat: number; heading: number | null; speed: number | null; ago: number } | null };
export type GroupState = {
  ride: { id: string; you: string; follow: string | null; leader: boolean; leaderName: string; mine: Member['state']; started: string; hasRoute: boolean; members: Member[] } | null;
  asks: { id: string; leaderName: string; riders: number }[];
};

// Ends rides past RIDE_HOURS. Every poll comes by here, so it writes at most once a minute.
// (A finished ride, its list of riders and its route are deleted after 30 days: lib/retention.ts.)
let closedAt = 0;
async function closeOld() {
  if (Date.now() - closedAt < 60_000) return;
  closedAt = Date.now();
  const done = await q<{ id: string }>(`UPDATE group_rides SET ended = now() WHERE ended IS NULL AND started < now() - make_interval(hours => $1) RETURNING id`, [RIDE_HOURS]);
  for (const r of done.rows) endPos(r.id);
}
// One rider's start and answer at a time (a double tap would otherwise make two rides), checked and written in one transaction.
const IN_RIDE = `SELECT 1 FROM group_members m JOIN group_rides g ON g.id = m.ride WHERE m.user_id = $1 AND m.state = 'in' AND g.ended IS NULL`;
const lockRider = `SELECT pg_advisory_xact_lock(hashtext('group:' || $1))`;

// The ride this rider is in (or leads), and the rides they are asked to.
export async function groupState(me: string): Promise<GroupState> {
  await closeOld();
  const mine = await q<{ id: string; leader: string; started: Date; state: Member['state']; has_route: boolean }>(
    `SELECT g.id, g.leader, g.started, m.state, g.route IS NOT NULL AS has_route
       FROM group_members m JOIN group_rides g ON g.id = m.ride WHERE m.user_id = $1 AND g.ended IS NULL AND m.state IN ('in', 'asked') ORDER BY g.started DESC`,
    [me],
  );
  const now = Date.now();
  const active = mine.rows.find((r) => r.state === 'in');
  let ride: GroupState['ride'] = null;
  if (active) {
    const who = await q<{ id: string; name: string; email: string; state: Member['state'] }>(
      `SELECT u.id, u.name, u.email, m.state FROM group_members m JOIN users u ON u.id = m.user_id WHERE m.ride = $1 AND ${NOT_REMOVED} ORDER BY lower(u.name), u.email`,
      [active.id],
    );
    const at = positions.get(active.id);
    const fallen = await fallenAmong(who.rows.filter((w) => w.state === 'in').map((w) => w.id)).catch(() => new Map<string, { ago: number; lon: number; lat: number }>());
    const members: Member[] = who.rows.map((w) => {
      const p = w.state === 'in' ? at?.get(w.id) : undefined;
      const fresh = p && now - p.at < STALE_MS * 15 ? p : undefined; // an old position is still shown, with its age, for half an hour
      return { id: w.id, name: shown(w.name, w.email), state: w.state, leader: w.id === active.leader, fallen: fallen.get(w.id), pos: fresh ? { lon: fresh.lon, lat: fresh.lat, heading: fresh.heading, speed: fresh.speed, ago: Math.round((now - fresh.at) / 1000) } : null };
    });
    const link = await q<{ code: string }>(`SELECT code FROM follow_links WHERE ride = $1 AND user_id = $2`, [active.id, me]);
    ride = { id: active.id, you: me, follow: link.rows[0]?.code ?? null, leader: active.leader === me, leaderName: members.find((m) => m.leader)?.name ?? '', mine: 'in', started: active.started.toISOString(), hasRoute: active.has_route, members };
  }
  const asked = mine.rows.filter((r) => r.state === 'asked');
  const asks: GroupState['asks'] = [];
  for (const a of asked) {
    const l = await q<{ name: string; email: string; n: number }>(`SELECT u.name, u.email, (SELECT count(*)::int FROM group_members WHERE ride = $1 AND state = 'in') AS n FROM users u WHERE u.id = $2 AND ${NOT_REMOVED}`, [a.id, a.leader]);
    if (l.rows[0]) asks.push({ id: a.id, leaderName: shown(l.rows[0].name, l.rows[0].email), riders: l.rows[0].n });
  }
  return { ride, asks };
}

// The leader starts a ride and asks friends. Only friends can be asked. `route`: the planned route, shared with those who join.
// `solo`: a ride of one, started only to share a follow link.
export async function startRide(me: string, ask: string[], route: unknown, solo = false): Promise<{ ok: true } | { error: string }> {
  await closeOld();
  const friends = new Set((await friendsOf(me)).map((f) => f.id));
  const who = [...new Set(ask)].filter((id) => friends.has(id)).slice(0, MEMBERS_MAX - 1);
  if (!who.length && !solo) return { error: 'Pick at least one friend' };
  // The line, the turns and the stops are shared. The fuel plan is not: it was worked out for the leader's tank.
  // Only a route with a real line is kept: a joiner's map opens it from its first and last point.
  let shared: unknown = null;
  if (route && typeof route === 'object' && hasLine((route as { coords?: unknown }).coords)) {
    const { fuel: _fuel, ironbutt: _iron, ...rest } = route as Record<string, unknown>;
    shared = rest;
  }
  const body = shared == null ? null : JSON.stringify(shared);
  if (body && body.length > 4_000_000) return { error: 'That route is too large to share' };
  return tx(async (t) => {
    await t(lockRider, [me]);
    if ((await t(IN_RIDE, [me])).rowCount) return { error: 'You are already in a group ride' };
    const g = await t<{ id: string }>(`INSERT INTO group_rides (leader, route) VALUES ($1, $2) RETURNING id`, [me, body]);
    await t(`INSERT INTO group_members (ride, user_id, state) VALUES ($1, $2, 'in')`, [g.rows[0].id, me]);
    for (const id of who) await t(`INSERT INTO group_members (ride, user_id, state) VALUES ($1, $2, 'asked')`, [g.rows[0].id, id]);
    return { ok: true as const };
  });
}
// More friends asked into a ride that is under way (leader only).
export async function askMore(me: string, ask: string[]) {
  const s = await groupState(me);
  if (!s.ride?.leader) return;
  const friends = new Set((await friendsOf(me)).map((f) => f.id));
  const room = MEMBERS_MAX - s.ride.members.length;
  for (const id of [...new Set(ask)].filter((x) => friends.has(x)).slice(0, Math.max(0, room)))
    await q(`INSERT INTO group_members (ride, user_id, state) VALUES ($1, $2, 'asked') ON CONFLICT (ride, user_id) DO UPDATE SET state = 'asked' WHERE group_members.state IN ('no', 'left')`, [s.ride.id, id]);
}
export async function answerRide(me: string, ride: string, yes: boolean): Promise<{ ok: true } | { error: string }> {
  await closeOld();
  return tx(async (t) => {
    await t(lockRider, [me]);
    if (yes && (await t(IN_RIDE, [me])).rowCount) return { error: 'Leave your current group ride first' };
    await t(`UPDATE group_members m SET state = $3 FROM group_rides g WHERE g.id = m.ride AND g.ended IS NULL AND m.ride = $1 AND m.user_id = $2 AND m.state = 'asked'`, [ride, me, yes ? 'in' : 'no']);
    return { ok: true as const };
  });
}
// A rider leaves; when the leader leaves, the ride ends for everyone.
export async function leaveRide(me: string) {
  const s = await groupState(me);
  if (!s.ride) return;
  if (s.ride.leader) {
    await q(`UPDATE group_rides SET ended = now() WHERE id = $1`, [s.ride.id]);
    endPos(s.ride.id);
  } else {
    await q(`UPDATE group_members SET state = 'left' WHERE ride = $1 AND user_id = $2`, [s.ride.id, me]);
    await q(`DELETE FROM follow_links WHERE ride = $1 AND user_id = $2`, [s.ride.id, me]);
    dropPos(s.ride.id, me);
  }
}
export async function rideRoute(me: string): Promise<unknown> {
  const r = await q<{ route: unknown }>(`SELECT g.route FROM group_members m JOIN group_rides g ON g.id = m.ride WHERE m.user_id = $1 AND m.state = 'in' AND g.ended IS NULL ORDER BY g.started DESC LIMIT 1`, [me]);
  return r.rows[0]?.route ?? null;
}
// A rider's latest position, for the ride they are in. Returns the ride as the others now see it.
export async function setPos(me: string, lon: number, lat: number, heading: number | null, speed: number | null): Promise<GroupState> {
  const s = await groupState(me);
  if (s.ride) {
    putPos(s.ride.id, me, { lon, lat, heading, speed, at: Date.now() });
    const mine = s.ride.members.find((m) => m.id === me);
    if (mine) mine.pos = { lon, lat, heading, speed, ago: 0 };
  }
  return s;
}

// ---- follow link: family at home sees one rider, without an account ----
// The link shows only the rider who made it, never the others in the ride. It
// stops when that rider switches it off or leaves, or when the ride ends.
export async function followOn(me: string): Promise<string | null> {
  const s = await groupState(me);
  if (!s.ride) return null;
  if (s.ride.follow) return s.ride.follow;
  const code = randomBytes(18).toString('base64url');
  await q(`INSERT INTO follow_links (code, ride, user_id) VALUES ($1, $2, $3) ON CONFLICT (ride, user_id) DO NOTHING`, [code, s.ride.id, me]);
  return (await q<{ code: string }>(`SELECT code FROM follow_links WHERE ride = $1 AND user_id = $2`, [s.ride.id, me])).rows[0]?.code ?? null;
}
// (A rider removed by an admin: their links stop at once, see followView.)
export async function followOff(me: string) {
  await q(`DELETE FROM follow_links WHERE user_id = $1`, [me]);
}
export type FollowView = { name: string; ended: boolean; pos: { lon: number; lat: number; ago: number } | null; route: [number, number][] | null };
export async function followView(code: string, withRoute: boolean): Promise<FollowView | null> {
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(code)) return null;
  const r = await q<{ ride: string; user_id: string; name: string; ended: Date | null; state: string; route: { coords?: unknown } | null }>(
    `SELECT f.ride, f.user_id, u.name, g.ended, m.state, ${withRoute ? 'g.route' : 'NULL::jsonb AS route'}
       FROM follow_links f JOIN group_rides g ON g.id = f.ride JOIN users u ON u.id = f.user_id JOIN group_members m ON m.ride = f.ride AND m.user_id = f.user_id
      WHERE f.code = $1 AND NOT EXISTS (SELECT 1 FROM removed_riders x WHERE x.sub = u.sub)`,
    [code],
  );
  const x = r.rows[0];
  if (!x) return null;
  const ended = !!x.ended || x.state !== 'in';
  const p = ended ? undefined : positions.get(x.ride)?.get(x.user_id);
  // the line of the route, thinned: a follower needs its shape, not every point
  let route: [number, number][] | null = null;
  const coords = x.route?.coords;
  if (Array.isArray(coords)) {
    const step = Math.max(1, Math.ceil(coords.length / 2000));
    route = coords.filter((c, i) => (i % step === 0 || i === coords.length - 1) && Array.isArray(c) && typeof c[0] === 'number' && typeof c[1] === 'number').map((c) => [c[0], c[1]] as [number, number]);
  }
  // only a first name is shown to someone without an account
  return { name: (x.name || '').split(' ')[0] || 'Rider', ended, pos: p ? { lon: p.lon, lat: p.lat, ago: Math.round((Date.now() - p.at) / 1000) } : null, route };
}
