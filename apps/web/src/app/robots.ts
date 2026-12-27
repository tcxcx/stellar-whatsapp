import type { MetadataRoute } from 'next';
import { site } from '@/lib/site';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', disallow: ['/api/', '/approve/'] },
    sitemap: new URL('/sitemap.xml', site).href,
  };
}
