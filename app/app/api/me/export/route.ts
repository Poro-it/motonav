import { NextResponse } from 'next/server';
import { hasDatabase, q } from '@/lib/db';
import { rider } from '@/lib/session';
import { getRecordingFor, getRideFor, getRouteFor, listFor, listRecordingsFor } from '@/lib/store';

// GET: everything MotoNav's server holds about the signed-in rider, as one
// JSON file (the right to a copy, GDPR art. 15 and 20). Only the rider's own
// rows: every query is keyed on the session's user. No tokens, no invite
// codes, nothing about other riders. The app adds what is kept on the phone.
export async function GET() {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  try {
    const list = await listFor(user);
    const routes = [];
    for (const r of list.routes) {
      const full = await getRouteFor(user, r.id);
      if (full) routes.push(full);
    }
    const recordedRides = [];
    for (const r of await listRecordingsFor(user)) {
      const full = await getRecordingFor(user, r.id);
      if (full) recordedRides.push(full);
    }
    const rideInProgress = await getRideFor(user);
    let account: Record<string, unknown> = { email: user.email, name: user.name };
    let sessions: unknown[] = [];
    let feedback: unknown[] = [];
    let invitation: unknown[] = [];
    let friends: unknown[] = [];
    let friendRequests: unknown[] = [];
    let groupRides: unknown[] = [];
    let followLinks: unknown[] = [];
    let emergencyContact: unknown = null;
    if (user.id !== 'local' && hasDatabase()) {
      const u = await q<{ created: Date; last_seen: Date }>(`SELECT created, last_seen FROM users WHERE id = $1`, [user.id]);
      account = { ...account, admin: user.admin, level: user.admin ? 'admin' : user.early ? 'early access' : 'rider', accountMade: u.rows[0]?.created, lastSignIn: u.rows[0]?.last_seen };
      // Friends and group rides: your side of them. Of the others only the name you already see in the app.
      friends = (await q(`SELECT u.name, f.since FROM friends f JOIN users u ON u.id = CASE WHEN f.a = $1 THEN f.b ELSE f.a END WHERE f.a = $1 OR f.b = $1 ORDER BY f.since`, [user.id]).catch(() => ({ rows: [] }))).rows;
      friendRequests = (
        await q(
          `SELECT CASE WHEN a.from_id = $1 THEN 'sent by you' ELSE 'sent to you' END AS direction, u.name, a.at
             FROM friend_asks a JOIN users u ON u.id = CASE WHEN a.from_id = $1 THEN a.to_id ELSE a.from_id END WHERE a.from_id = $1 OR a.to_id = $1 ORDER BY a.at`,
          [user.id],
        ).catch(() => ({ rows: [] }))
      ).rows;
      groupRides = (
        await q(
          `SELECT g.started, g.ended, g.leader = $1 AS "youLed", m.state AS "yourPlace", g.route IS NOT NULL AS "hadSharedRoute"
             FROM group_members m JOIN group_rides g ON g.id = m.ride WHERE m.user_id = $1 ORDER BY g.started DESC`,
          [user.id],
        ).catch(() => ({ rows: [] }))
      ).rows;
      followLinks = (await q(`SELECT made, 'on' AS state FROM follow_links WHERE user_id = $1 ORDER BY made`, [user.id]).catch(() => ({ rows: [] }))).rows;
      emergencyContact = (await q(`SELECT email, made FROM emergency_contacts WHERE user_id = $1`, [user.id]).catch(() => ({ rows: [] }))).rows[0] ?? null;
      sessions = (await q(`SELECT created AS "signedIn", expires FROM sessions WHERE user_id = $1 ORDER BY created DESC`, [user.id])).rows;
      if (user.email) {
        feedback = (await q(`SELECT at, kind, text, page, browser, status FROM feedback WHERE from_email = $1 ORDER BY at DESC`, [user.email])).rows;
        invitation = (await q(`SELECT at AS "joined" FROM invite_joins WHERE email = $1 ORDER BY at`, [user.email])).rows;
      }
    }
    const body = {
      about: 'Everything the MotoNav server holds about you. Your password is kept by the sign-in service as a hash and cannot be exported.',
      made: new Date().toISOString(),
      account,
      sessions,
      places: list.places,
      routes,
      rideInProgress,
      // each point: longitude, latitude, seconds from the start, km/h, height in metres (-1000: none)
      recordedRides,
      feedback,
      invitation,
      friends,
      friendRequests,
      // positions in a group ride are never stored, so there are none to give
      groupRides,
      // the link's key is left out: it is what lets someone watch you
      followLinks,
      // crash detection: the person you named. A suspected fall is kept a day at most, so there is none to give.
      emergencyContact,
    };
    return new NextResponse(JSON.stringify(body), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="motonav-data-${new Date().toISOString().slice(0, 10)}.json"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch {
    return NextResponse.json({ error: 'Could not collect your data. Try again in a minute.' }, { status: 503 });
  }
}
