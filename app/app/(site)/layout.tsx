import type { Metadata, Viewport } from 'next';
import { Hanken_Grotesk, IBM_Plex_Mono, Newsreader } from 'next/font/google';
import Beacon from '@/components/Beacon';
import { SITE, SITE_DESCRIPTION, SITE_TITLE } from '@/lib/site';
import './landing.css';

// The typefaces are fetched when the site is built and served from our own
// address: a visitor's browser asks no other company for anything.
const display = Hanken_Grotesk({ subsets: ['latin', 'latin-ext'], weight: ['500', '600'], variable: '--ff-display', display: 'swap' });
const body = Newsreader({ subsets: ['latin', 'latin-ext'], weight: ['400', '500'], variable: '--ff-body', display: 'swap' });
const outlier = IBM_Plex_Mono({ subsets: ['latin'], weight: ['400', '500'], variable: '--ff-outlier', display: 'swap' });

const SHARE = { url: '/site/share.jpg', width: 1200, height: 630, alt: 'An empty road running into a green mountain valley, with the name MotoNav' };

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: { default: SITE_TITLE, template: '%s | MotoNav' },
  description: SITE_DESCRIPTION,
  applicationName: 'MotoNav',
  manifest: '/manifest.webmanifest',
  icons: { icon: [{ url: '/favicon.ico', sizes: '48x48' }, { url: '/icon.svg', type: 'image/svg+xml' }], apple: '/apple-touch-icon.png' },
  openGraph: { type: 'website', siteName: 'MotoNav', url: '/', title: SITE_TITLE, description: SITE_DESCRIPTION, locale: 'en', images: [SHARE] },
  twitter: { card: 'summary_large_image', title: SITE_TITLE, description: SITE_DESCRIPTION, images: [SHARE] },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#10151f' };

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable} ${outlier.variable}`}>
      <body>
        {children}
        <Beacon />
      </body>
    </html>
  );
}
