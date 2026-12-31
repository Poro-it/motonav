'use client';

import { useEffect, useState } from 'react';

// A sign-in that did not finish lands on the front page with ?signin=expired or ?signin=failed
// (app/api/auth/callback). This says so, in the banner's place, and offers the way back in.
// A rider who has just removed their account lands here with ?removed=1 and is told what happens next.
export default function SignInNote() {
  const [why, setWhy] = useState('');
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const v = q.get('signin');
    if (v === 'expired' || v === 'failed') setWhy(v);
    else if (q.get('removed') === '1') setWhy('removed');
  }, []);
  if (!why) return null;
  if (why === 'removed')
    return (
      <div className="banner" role="status">
        <div className="container">
          <span>
            Your account is removed. It is deleted for good in 14 days; write to <a href="mailto:info@motonav.app">info@motonav.app</a> to get it back.
          </span>
        </div>
      </div>
    );
  return (
    <div className="banner" role="alert">
      <div className="container">
        <span>{why === 'expired' ? 'That sign-in took too long and ran out.' : 'The sign-in did not go through.'}</span>
        <a href="/app">Sign in again</a>
      </div>
    </div>
  );
}
