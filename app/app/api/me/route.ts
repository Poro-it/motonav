import { NextResponse } from 'next/server';
import { authOn, rider } from '@/lib/session';

export async function GET() {
  const user = await rider();
  if (user instanceof NextResponse) return user;
  return NextResponse.json({ email: user.email, name: user.name, signedIn: authOn(), admin: user.admin, satFi: !!process.env.NLS_API_KEY });
}
