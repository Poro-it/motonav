import type { Metadata } from 'next';
import { linkOpen, validCode } from '@/lib/invites';
import { authOn } from '@/lib/session';
import { SiteFooter } from '../../Chrome';
import { freeCountries, listed } from '../../facts';
import JoinForm, { WaitForm } from './JoinForm';

export const metadata: Metadata = { title: 'Join MotoNav', robots: { index: false } };
export const dynamic = 'force-dynamic';

// The page an invite link opens: make an account, or learn the link is spent.
export default async function Join({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  // 'down': the database did not answer, which is not the same as a link that has run out
  const open = authOn() ? await linkOpen(code).catch(() => 'down' as const) : null;
  const free = open ? await freeCountries() : [];
  if (open === 'down')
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
            <div className="head">
              <h1>We cannot check this link right now.</h1>
              <p className="lead">Nothing is wrong with your invite. Try again in a minute.</p>
            </div>
          </div>
        </main>
      </>
    );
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
                <p className="lead">Make your account and ride.{free.length ? ` ${listed(free)} ${free.length > 1 ? 'are' : 'is'} free.` : ''}</p>
                <p>
                  MotoNav is a motorcycle route planner and navigator, made and run by Poro-IT OÜ in Tallinn, Estonia. A rider who uses it sent you this link. Your
                  password is kept only as a hash by our own sign-in service at id.motonav.app, on our own server in Helsinki; there is no advertising and nothing is
                  sold. The <a href="/privacy">privacy page</a> lists everything that is kept, and the{' '}
                  <a href="https://github.com/Poro-it/motonav">source code</a> is public.
                </p>
              </div>
              <JoinForm code={code} />
            </>
          ) : (
            <>
              <div className="head">
                <h1>This invite link has run out.</h1>
                <p className="lead">It was used up, taken back, or is past its date. Leave your email and we invite you when there is a place.</p>
                <p>
                  <a className="btn" href="/">
                    To the front page
                  </a>
                </p>
              </div>
              {authOn() && validCode(code) && <WaitForm code={code} />}
            </>
          )}
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
