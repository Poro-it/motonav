import type { MetadataRoute } from 'next';
import { SITE } from '@/lib/site';

// The front page is for search engines; the app, the sign-in and invite links are not.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: ['/app', '/api/', '/join/', '/follow/'] }],
    sitemap: `${SITE}/sitemap.xml`,
    host: SITE,
  };
}
