import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getLocaleBundle, SUPPORTED_LANGUAGE_CODES } from '@stellar-whatsapp/i18n';
import { renderLegalPageHtml } from '../../apps/api/src/approval/pages';

const SLUGS = ['privacy', 'terms', 'data-deletion'] as const;
const VARIANTS = ['default', ...SUPPORTED_LANGUAGE_CODES] as const;

export type LegalSlug = (typeof SLUGS)[number];
export type LegalVariant = (typeof VARIANTS)[number];

export function buildLegalPageMap(): Record<LegalSlug, Record<LegalVariant, string>> {
  const out = {} as Record<LegalSlug, Record<LegalVariant, string>>;
  for (const slug of SLUGS) {
    const byVariant = {} as Record<LegalVariant, string>;
    byVariant.default = renderLegalPageHtml(slug, getLocaleBundle('en'), null);
    for (const lang of SUPPORTED_LANGUAGE_CODES) {
      byVariant[lang] = renderLegalPageHtml(slug, getLocaleBundle(lang), lang);
    }
    out[slug] = byVariant;
  }
  return out;
}

export function renderGeneratedJson(): string {
  return JSON.stringify(buildLegalPageMap(), null, 2) + '\n';
}

if (import.meta.main) {
  const dir = dirname(fileURLToPath(import.meta.url));
  const outPath = resolve(dir, 'src/generated-pages.json');
  writeFileSync(outPath, renderGeneratedJson(), 'utf8');
  console.log(`Generated ${outPath}`);
}
