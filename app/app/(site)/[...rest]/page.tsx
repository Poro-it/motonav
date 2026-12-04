import { notFound } from 'next/navigation';

// Every address that is no page of ours ends here, so it gets our own
// "not found" page (../not-found.tsx) inside the site's layout.
export default function Missing() {
  notFound();
}
