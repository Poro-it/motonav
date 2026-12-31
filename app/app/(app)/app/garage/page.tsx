'use client';

import dynamic from 'next/dynamic';

// The garage: the rider's bikes with their 3D models. Drawn in the browser only:
// the bikes are kept in this browser, and the texts follow the language chosen here.
const GaragePage = dynamic(() => import('@/components/GaragePage'), {
  ssr: false,
  loading: () => (
    <div className="overlay garage">
      <div className="overlay-body">
        <p className="muted">Loading…</p>
      </div>
    </div>
  ),
});

export default function Page() {
  return <GaragePage />;
}
