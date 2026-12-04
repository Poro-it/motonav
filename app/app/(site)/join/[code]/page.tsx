import type { Metadata } from 'next';
import { linkOpen } from '@/lib/invites';
import { authOn } from '@/lib/session';
import JoinForm from './JoinForm';

export const metadata: Metadata = { title: 'Join MotoNav', robots: { index: false } };
export const dynamic = 'force-dynamic';

// The page an invite link opens: make an account, or learn the link is spent.
export default async function Join({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const open = authOn() ? await linkOpen(code).catch(() => null) : null;
  return (
    <>
      <header className="nav">
        <div className="container">
          <a className="wordmark" href="/" aria-label="MotoNav, front page">
            MotoNav
          </a>
        </div>
      </header>
      <main id="main" className="join">
        <div className="container grid">
          {open ? (
            <>
              <div className="head">
                <h1>You are invited.</h1>
                <p className="lead">Make your account and ride. Finland, Estonia, Latvia and Lithuania are free.</p>
              </div>
              <JoinForm code={code} />
            </>
          ) : (
            <div className="head">
              <h1>This invite link has run out.</h1>
              <p className="lead">It was used up, taken back, or is past its date. Ask the rider who sent it for a new one.</p>
              <p>
                <a className="btn" href="/">
                  To the front page
                </a>
              </p>
            </div>
          )}
        </div>
      </main>
    </>
  );
}
