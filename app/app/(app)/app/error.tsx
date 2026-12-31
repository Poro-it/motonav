'use client';

import { useEffect } from 'react';

// Shown in place of the app's screen when it fails while drawing. A ride in progress and
// everything saved are kept (on the server and on the phone), so loading again loses nothing.
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('app screen failed:', error.digest ?? error.message);
  }, [error]);
  return (
    <main className="crash" role="alert">
      <h1>MotoNav stopped.</h1>
      <p>Something went wrong on this screen. Your saved routes and a ride in progress are kept.</p>
      <div className="actions">
        <button className="primary" onClick={() => location.reload()}>
          Load again
        </button>
        <button className="secondary" onClick={reset}>
          Try to carry on
        </button>
      </div>
    </main>
  );
}
