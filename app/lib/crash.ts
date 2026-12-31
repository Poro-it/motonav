// Crash alert, the server's side.
//
// The phone feels a hard impact and tells us at once ("suspect"), then asks
// the rider "are you OK?". If the rider answers, the phone says so ("clear")
// and nothing happens. If no answer reaches us by the time the fall is due,
// we raise the alarm ourselves: that is the point of telling us first, since
// a broken phone or an unconscious rider cannot send anything later.
//
// Raising the alarm does two things: the riders in the same group ride see
// it (groupState reads the falls), and the rider's emergency contact gets a
// mail with the position.
//
// Not a certified emergency call: it reaches people, not the rescue service.
import { q } from './db';
import { tooOften } from './limit';
import { tellContact, tellRider } from './mail';
import { appUrl } from './oidc';

// From the phone's first word to the alarm. The phone's own countdown is 60 s and it sends "suspect" again when it starts.
const WAIT_S = 90;
// On trial: admins only until it is opened (the one place that decides).
export const crashOpen = (user: { admin: boolean }) => user.admin;
const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]{2,}$/;

export type Fallen = { ago: number; lon: number; lat: number };

// A hard impact was felt at this place. Asked again, it moves the alarm on (the phone's countdown began).
export async function suspect(me: string, lon: number, lat: number) {
  if (await tooOften(`fall:${me}`, 30, 3600_000)) return;
  await q(
    `INSERT INTO falls (user_id, due, lon, lat) VALUES ($1, now() + make_interval(secs => $2), $3, $4)
     ON CONFLICT (user_id) DO UPDATE SET due = EXCLUDED.due, lon = EXCLUDED.lon, lat = EXCLUDED.lat WHERE falls.raised IS NULL`,
    [me, WAIT_S, lon, lat],
  );
}

// The rider answered: they are fine. When the alarm had gone out, the contact is told that too.
export async function clear(me: string) {
  const r = await q<{ raised: Date | null }>(`DELETE FROM falls WHERE user_id = $1 RETURNING raised`, [me]);
  if (!r.rows[0]?.raised) return;
  const who = await q<{ name: string; email: string; contact: string | null }>(
    `SELECT u.name, u.email, c.email AS contact FROM users u LEFT JOIN emergency_contacts c ON c.user_id = u.id WHERE u.id = $1`,
    [me],
  );
  const w = who.rows[0];
  if (w?.contact) await tellContact(w.contact, `${nameOf(w)} says they are OK (MotoNav)`, [`${nameOf(w)} has answered on the phone: they are OK.`, '', 'The earlier message from MotoNav crash detection can be set aside.']);
}

// The countdown on the phone ran out: raise the alarm now instead of waiting for it to fall due.
export async function raiseNow(me: string) {
  await q(`UPDATE falls SET due = now() WHERE user_id = $1 AND raised IS NULL`, [me]);
  await raiseDue();
}

const nameOf = (w: { name: string; email: string }) => w.name || w.email.split('@')[0];

// Alarms that fell due with no answer. Run every few seconds (armFalls) and safe to run from several places at once:
// the UPDATE hands each fall to one caller only.
export async function raiseDue() {
  const due = await q<{ user_id: string; at: Date; lon: number; lat: number }>(`UPDATE falls SET raised = now() WHERE raised IS NULL AND due <= now() RETURNING user_id, at, lon, lat`);
  for (const f of due.rows) {
    try {
      const who = await q<{ name: string; email: string; contact: string | null }>(
        `SELECT u.name, u.email, c.email AS contact FROM users u LEFT JOIN emergency_contacts c ON c.user_id = u.id WHERE u.id = $1`,
        [f.user_id],
      );
      const w = who.rows[0];
      if (!w?.contact || (await tooOften(`fallmail:${f.user_id}`, 3, 86400_000))) continue;
      const name = nameOf(w);
      const lat = f.lat.toFixed(5);
      const lon = f.lon.toFixed(5);
      // in a ride (a group, or alone with a follow link) the contact can also watch the live position
      // (loaded here, not at the top: group.ts reads the falls from this file)
      const { followOn } = await import('./group');
      const code = await followOn(f.user_id).catch(() => null);
      await tellContact(w.contact, `${name} may have crashed (MotoNav)`, [
        `${name}'s phone felt a hard impact at ${f.at.toISOString().slice(11, 16)} UTC while riding, and ${name} has not answered the check on the phone.`,
        '',
        `Position: ${lat}, ${lon}`,
        `Map: https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=16/${lat}/${lon}`,
        ...(code ? [`Live position: ${appUrl()}/follow/${code}`] : []),
        '',
        `Call ${name} first. If you cannot reach them, call the emergency number (112 in Europe) and give the position above.`,
        '',
        'This message was sent automatically by MotoNav crash detection. It can be a false alarm, for example a dropped phone. MotoNav has not called the rescue service.',
      ]);
    } catch (e) {
      console.error('crash alert failed:', e instanceof Error ? e.message : e);
    }
  }
  await q(`DELETE FROM falls WHERE at < now() - interval '1 day'`);
}

// The alarms that are out, for these riders (a group ride's members).
export async function fallenAmong(ids: string[]): Promise<Map<string, Fallen>> {
  const out = new Map<string, Fallen>();
  if (!ids.length) return out;
  const r = await q<{ user_id: string; raised: Date; lon: number; lat: number }>(`SELECT user_id, raised, lon, lat FROM falls WHERE raised IS NOT NULL AND user_id = ANY($1::uuid[])`, [ids]);
  for (const f of r.rows) out.set(f.user_id, { ago: Math.round((Date.now() - f.raised.getTime()) / 1000), lon: f.lon, lat: f.lat });
  return out;
}

// What the phone needs to know: who is told, and whether an alarm of mine is waiting or out.
export async function crashState(me: string): Promise<{ contact: string; pending: boolean; raised: boolean }> {
  const c = await q<{ email: string }>(`SELECT email FROM emergency_contacts WHERE user_id = $1`, [me]);
  const f = await q<{ raised: Date | null }>(`SELECT raised FROM falls WHERE user_id = $1`, [me]);
  return { contact: c.rows[0]?.email ?? '', pending: !!f.rows[0] && !f.rows[0].raised, raised: !!f.rows[0]?.raised };
}

// The person to tell. They get one mail saying so, so nobody is named without knowing. '' removes them.
export async function setContact(me: { id: string; name: string; email: string }, email: string): Promise<{ ok: true } | { error: string }> {
  const to = email.trim().toLowerCase();
  if (!to) {
    await q(`DELETE FROM emergency_contacts WHERE user_id = $1`, [me.id]);
    return { ok: true };
  }
  if (to.length > 200 || !EMAIL.test(to)) return { error: 'That does not look like an email address' };
  if (await tooOften(`contact:${me.id}`, 5, 86400_000)) return { error: 'Changed too often today. Try again tomorrow.' };
  await q(`INSERT INTO emergency_contacts (user_id, email) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET email = EXCLUDED.email, made = now()`, [me.id, to]);
  const name = nameOf(me);
  await tellRider(to, `${name} named you as their emergency contact in MotoNav`, [
    `${name} rides a motorcycle with the MotoNav app and has named you as the person to tell if the app's crash detection goes off.`,
    '',
    'There is nothing to do now. If the phone ever feels a hard impact and gets no answer from the rider, you get a mail from this address with the position.',
    '',
    `If you do not know ${name} or do not want these messages, answer this mail and we take your address out.`,
  ]);
  return { ok: true };
}

// The clock that raises alarms, started once when the server starts (instrumentation.ts).
const clock = globalThis as unknown as { mnFallClock?: ReturnType<typeof setInterval> };
export function armFalls() {
  if (clock.mnFallClock || !process.env.DATABASE_URL) return;
  clock.mnFallClock = setInterval(() => void raiseDue().catch(() => {}), 5000);
  clock.mnFallClock.unref?.();
}
