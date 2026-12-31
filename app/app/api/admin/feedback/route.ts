import { NextResponse } from 'next/server';
import { listFeedback, readerToken, setStatus } from '@/lib/feedback';
import { logAdmin } from '@/lib/keycloakAdmin';
import { requireAdmin, serviceDown } from '@/lib/session';

// GET: open bugs and wishes; ?all=1 also the finished ones. For admins, and for the vault run with its token.
export async function GET(req: Request) {
  if (!readerToken(req)) {
    const user = await requireAdmin(req);
    if (user instanceof NextResponse) return user;
  }
  try {
    return NextResponse.json({ items: await listFeedback(new URL(req.url).searchParams.get('all') === '1') });
  } catch {
    return NextResponse.json({ error: 'The database is not answering' }, { status: 503 });
  }
}

// PATCH { id, status }: an admin sets new | doing | done | closed.
export async function PATCH(req: Request) {
  const user = await requireAdmin(req, { change: true });
  if (user instanceof NextResponse) return user;
  const body = await req.json().catch(() => null);
  try {
    if (!(await setStatus(body?.id, body?.status))) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
    await logAdmin(user.email, `feedback ${body.status}`, body.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return serviceDown('admin feedback', e);
  }
}
