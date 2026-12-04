import type { Metadata, Viewport } from 'next';
import Beacon from '@/components/Beacon';
import '../globals.css';

export const metadata: Metadata = {
  title: 'MotoNav',
  description: 'Motorcycle route planner',
  robots: { index: false, follow: false },
  manifest: '/manifest.webmanifest',
  icons: { icon: [{ url: '/favicon.ico', sizes: '48x48' }, { url: '/icon.svg', type: 'image/svg+xml' }], apple: '/apple-touch-icon.png' },
};
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  viewportFit: 'cover',
  themeColor: '#10151f',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Beacon />
      </body>
    </html>
  );
}
