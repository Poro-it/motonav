'use client';

// The last resort: the layout itself failed, so no stylesheet of ours is loaded.
// Plain page in the browser's own colours, with the one thing that helps.
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ colorScheme: 'light dark', font: '17px/1.5 system-ui, sans-serif', margin: 0, padding: '15vh 24px', maxWidth: '34rem', marginInline: 'auto' }}>
        <h1 style={{ fontSize: '28px' }}>MotoNav stopped.</h1>
        <p>Something went wrong on our side. Your saved routes are kept.</p>
        <p>
          <button style={{ font: 'inherit', minHeight: '48px', padding: '0 20px' }} onClick={() => (location.href = '/')}>
            Load again
          </button>{' '}
          <button style={{ font: 'inherit', minHeight: '48px', padding: '0 20px' }} onClick={reset}>
            Try to carry on
          </button>
        </p>
      </body>
    </html>
  );
}
