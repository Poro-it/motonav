'use client';

import { useEffect } from 'react';

// Shown in place of a page of the site that failed while it was being made or drawn.
export default function SiteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('page failed:', error.digest ?? error.message);
  }, [error]);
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
            <h1>This page hit a pothole.</h1>
            <p className="lead">Something went wrong on our side. Try again; if it keeps happening, write to info@motonav.app.</p>
            <p className="actions">
              <button className="btn btn--primary" onClick={reset}>
                Try again
              </button>
              <a className="btn" href="/">
                To the front page
              </a>
            </p>
          </div>
        </div>
      </main>
    </>
  );
}
