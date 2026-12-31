// Facts the site's pages share, kept in one place so they cannot drift apart.
import { coverage } from '@/lib/coverage';

// The day this build was made, for the front page and the founder page (sitemap,
// structured data): they change with almost every deploy.
export const BUILT = new Date().toISOString().slice(0, 10);

// The day the privacy notice and the terms last changed. Change both with their text.
export const LEGAL_DAY = '2026-12-13';
export const LEGAL_UPDATED = '13 December 2026';

// The picture a shared link shows, and a page's own share card. Next replaces the
// layout's openGraph and twitter objects whole, so every page that sets its own
// title for sharing must carry the picture again.
export const SHARE = { url: '/site/share.jpg', width: 1200, height: 630, alt: 'An empty road running into a green mountain valley, with the name MotoNav' };
export const shareCard = (url: string, title: string, description: string, type: 'website' | 'profile' = 'website') => ({
  openGraph: { type, siteName: 'MotoNav', url, title, description, locale: 'en', images: [SHARE] },
  twitter: { card: 'summary_large_image' as const, title, description, images: [SHARE] },
});

// "Estonia, Latvia and Finland"
export const listed = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

// The countries every rider can plan in today. Nothing costs money, so these are
// the free ones. Follows the admin Maps page, like the table on the front page.
export async function freeCountries(): Promise<string[]> {
  return (await coverage()).filter((c) => c.routes === 'public').map((c) => c.name);
}
