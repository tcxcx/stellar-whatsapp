import { SUPPORTED_LANGUAGE_CODES } from '@stellar-whatsapp/i18n';
import type { MetadataRoute } from 'next';
import { aboutUrl, languages } from '@/lib/site';

export default function sitemap(): MetadataRoute.Sitemap {
  return SUPPORTED_LANGUAGE_CODES.map((language) => ({
    url: aboutUrl(language),
    alternates: { languages },
  }));
}
