import type { MetadataRoute } from 'next';
import { SITE } from '@/lib/site';
import { BUILT, LEGAL_DAY } from './(site)/facts';

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${SITE}/`, lastModified: BUILT, changeFrequency: 'monthly', priority: 1 },
    { url: `${SITE}/founder`, lastModified: BUILT, changeFrequency: 'yearly', priority: 0.6 },
    { url: `${SITE}/privacy`, lastModified: LEGAL_DAY, changeFrequency: 'yearly', priority: 0.3 },
    { url: `${SITE}/terms`, lastModified: LEGAL_DAY, changeFrequency: 'yearly', priority: 0.3 },
  ];
}
