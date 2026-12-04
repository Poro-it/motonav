import type { MetadataRoute } from 'next';
import { SITE, SITE_UPDATED } from '@/lib/site';

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${SITE}/`, lastModified: SITE_UPDATED, changeFrequency: 'monthly', priority: 1 },
    { url: `${SITE}/founder`, lastModified: SITE_UPDATED, changeFrequency: 'yearly', priority: 0.6 },
    { url: `${SITE}/privacy`, lastModified: SITE_UPDATED, changeFrequency: 'yearly', priority: 0.3 },
    { url: `${SITE}/terms`, lastModified: SITE_UPDATED, changeFrequency: 'yearly', priority: 0.3 },
  ];
}
