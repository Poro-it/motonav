import type { Metadata } from 'next';
import NotFoundActions from './NotFoundActions';

export const metadata: Metadata = { title: 'Page not found', robots: { index: false } };

// The page for an address that does not exist. A rider who is signed in is
// sent back to the app; anyone else is offered the sign-in. `data-missing`
// tells the visit counter (components/Beacon.tsx) to count it as a missing
// page, so the admin screen shows which addresses people fail on.
export default function NotFound() {
  return (
    <>
      <header className="nav">
        <div className="container">
          <a className="wordmark" href="/" aria-label="MotoNav, front page">
            MotoNav
          </a>
        </div>
      </header>
      <main id="main" className="join" data-missing>
        <div className="container grid">
          <div className="head">
            <h1>This road is not on the map.</h1>
            <NotFoundActions />
          </div>
        </div>
      </main>
    </>
  );
}
