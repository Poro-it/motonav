'use client';

import dynamic from 'next/dynamic';

// The account page: every rider's own data, and the admin tabs for admins.
// /app/account and /app/admin are the same page. It is drawn in the browser
// only, because its texts follow the language chosen there.
// Until the page's code has arrived, a line says it is coming (not a blank screen).
const AccountPage = dynamic(() => import('@/components/AdminPage'), {
  ssr: false,
  loading: () => (
    <div className="overlay admin">
      <div className="overlay-body">
        <p className="muted">Loading…</p>
      </div>
    </div>
  ),
});

export default function Page() {
  return <AccountPage />;
}
