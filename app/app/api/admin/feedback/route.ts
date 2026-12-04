import { NextResponse } from 'next/server';
import { listFeedback, readerToken, setStatus } from '@/lib/feedback';
import { appUrl } from '@/lib/oidc';
import { authOn, rider } from '@/lib/session';

const isAdmin = async () => {
  const user = await rider();
  return !(user instanceof NextResponse) && authOn() && user.admin;
};

// GET: open bugs and wishes; ?all=1 also the finished ones. For admins, and for the vault run with its token.
export async function GET(req: Request) {
  if (!readerToken(req) && !(await isAdmin())) return NextResponse.json({ error: 'Admins only' }, { status: 403 });
  try {
    return NextResponse.json({ items: await listFeedback(new URL(req.url).searchParams.get('all') === '1') });
  } catch {
    return NextResponse.json({ error: 'The database is not answering' }, { status: 503 });
  }
}

// PATCH { id, status }: an admin sets new | doing | done | closed.
export async function PATCH(req: Request) {
  if (!(await isAdmin()) || req.headers.get('origin') !== appUrl()) return NextResponse.json({ error: 'Admins only' }, { status: 403 });
  const body = await req.json().catch(() => null);
  return (await setStatus(body?.id, body?.status)) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'Bad request' }, { status: 400 });
}
