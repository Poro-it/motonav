'use client';

import { useEffect, useState } from 'react';

// The way on from a page that does not exist: into the app for a rider who is
// signed in, to the sign-in for anyone else (/app sends them there by itself).
export default function NotFoundActions() {
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => {
    fetch('/api/me')
      .then((r) => (r.ok ? r.json() : null))
      .then((me) => setSignedIn(!!me?.signedIn))
      .catch(() => {});
  }, []);
  return (
    <>
      <p className="lead">The page you asked for does not exist, or it has moved. {signedIn ? 'Your rides are where you left them.' : 'Sign in to get to your rides.'}</p>
      <p className="actions">
        <a className="btn btn--primary" href="/app">
          {signedIn ? 'Open MotoNav' : 'Sign in'}
        </a>
        <a className="btn" href="/">
          To the front page
        </a>
      </p>
    </>
  );
}
