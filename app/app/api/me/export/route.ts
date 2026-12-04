import { NextResponse } from 'next/server';
import { hasDatabase, q } from '@/lib/db';
import { rider } from '@/lib/session';
import { getRouteFor, listFor } from '@/lib/store';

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
    let account: Record<string, unknown> = { email: user.email, name: user.name };
    let sessions: unknown[] = [];
    let feedback: unknown[] = [];
    let invitation: unknown[] = [];
    if (user.id !== 'local' && hasDatabase()) {
      const u = await q<{ created: Date; last_seen: Date }>(`SELECT created, last_seen FROM users WHERE id = $1`, [user.id]);
      account = { ...account, admin: user.admin, accountMade: u.rows[0]?.created, lastSignIn: u.rows[0]?.last_seen };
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
      feedback,
      invitation,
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
