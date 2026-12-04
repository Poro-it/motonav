import { NextResponse } from 'next/server';
import { appUrl, logoutUrl } from '@/lib/oidc';
import { authOn, closeSession } from '@/lib/session';

// POST only: a link on another site must not be able to sign the rider out.
export async function POST() {
  if (!authOn()) return NextResponse.json({ url: `${appUrl()}/` });
  const idToken = await closeSession().catch(() => null);
  return NextResponse.json({ url: logoutUrl(idToken) });
}
