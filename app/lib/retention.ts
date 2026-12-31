// How long the database keeps what is not a rider's own saved data. Run at most once a day,
// from purgeDue() (lib/keycloakAdmin.ts), which riders and admins pass by; needs no timer of its own.
// The privacy page lists the same periods: change them together.
//
//   sign-in sessions       deleted when they expire (30 days after sign-in at most)
//   feedback               finished (done, closed): deleted 12 months after it was sent;
//                          still open after 12 months: the text stays, the sender's address and browser are blanked
//   invite sign-ups        (invite_joins: which address used which link) deleted after 90 days;
//                          the link keeps only its count of places used
//   waiting list           deleted 12 months after the address was left
//   friend QR codes        deleted once run out (10 minutes)
//   finished group rides   deleted 30 days after they ended (lib/group.ts)
//   admin log              1 year (lib/keycloakAdmin.ts)
//   visit statistics       14 months; the day's salt only for that day (lib/sitestats.ts)
import { q } from './db';

let doneAt = 0;
const DAY = 86400_000;

export async function dailyCleanup() {
  if (Date.now() - doneAt < DAY) return;
  doneAt = Date.now();
  const steps: [string, string][] = [
    ['sessions', `DELETE FROM sessions WHERE expires < now()`],
    ['feedback', `DELETE FROM feedback WHERE status IN ('done', 'closed') AND at < now() - interval '12 months'`],
    ['feedback senders', `UPDATE feedback SET from_email = '', browser = '' WHERE at < now() - interval '12 months' AND (from_email <> '' OR browser <> '')`],
    ['invite sign-ups', `DELETE FROM invite_joins WHERE at < now() - interval '90 days'`],
    ['waiting list', `DELETE FROM waitlist WHERE at < now() - interval '12 months'`],
    ['friend codes', `DELETE FROM friend_codes WHERE expires < now()`],
    ['group rides', `DELETE FROM group_rides WHERE ended < now() - interval '30 days'`],
  ];
  let failed = false;
  for (const [what, sql] of steps) {
    try {
      await q(sql);
    } catch (e) {
      failed = true;
      console.error(`clean-up of ${what} failed:`, e instanceof Error ? e.message : e);
    }
  }
  if (failed) doneAt = Date.now() - DAY + 3600_000; // again in an hour
}
