import type { Metadata } from 'next';
import FollowMap from './FollowMap';

export const metadata: Metadata = { title: 'Follow a ride', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

// The page a follow link opens: one rider on a map, for family at home. No account needed.
export default async function Follow({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return (
    <>
      <header className="nav">
        <div className="container">
          <a className="wordmark" href="/" aria-label="MotoNav, front page">
            MotoNav
          </a>
        </div>
      </header>
      <main id="main" className="follow">
        <FollowMap code={code} />
      </main>
    </>
  );
}
