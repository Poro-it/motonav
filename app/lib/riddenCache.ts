// The rider's ridden roads, worked out from their recorded rides and kept in
// memory until their rides change. Used by the map layer (/api/rides/ridden)
// and by "New roads for me" in the planner (/api/route).
import type { User } from './session';
import { recordingLinesFor } from './store';
import { riddenRoads, type RiddenResult } from './ridden';

const kept = new Map<string, { sig: string; result: RiddenResult }>();
const KEEP_USERS = 200;

export async function riddenFor(user: User): Promise<RiddenResult> {
  const rides = await recordingLinesFor(user);
  const sig = rides
    .map((r) => `${r.id}:${r.pts.length}`)
    .sort()
    .join(',');
  let hit = kept.get(user.id);
  if (!hit || hit.sig !== sig) {
    hit = { sig, result: riddenRoads(rides) };
    kept.delete(user.id);
    kept.set(user.id, hit);
    if (kept.size > KEEP_USERS) kept.delete(kept.keys().next().value!);
  }
  return hit.result;
}

// The ridden roads as plain lines, for the planner.
export const riddenLines = async (user: User): Promise<[number, number][][]> => (await riddenFor(user)).features.map((f) => f.geometry.coordinates);
