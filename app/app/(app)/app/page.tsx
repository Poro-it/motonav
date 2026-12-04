'use client';

import dynamic from 'next/dynamic';

// The map needs the browser; nothing useful can be rendered on the server.
const App = dynamic(() => import('@/components/App'), { ssr: false });

export default function Page() {
  return <App />;
}
