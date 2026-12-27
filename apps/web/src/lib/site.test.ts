import { whatsappEntry } from './site';
import { expect, test } from 'bun:test';
import { SUPPORTED_LANGUAGE_CODES, detectMessageLocale } from '@stellar-whatsapp/i18n';
import { generateMetadata } from '../app/about/page';
import manifest from '../app/manifest';
import sitemap from '../app/sitemap';

test('only public, localized Pasillo pages are advertised to crawlers', async () => {
  const entries = sitemap();
  expect(entries).toHaveLength(SUPPORTED_LANGUAGE_CODES.length);
  for (const lang of SUPPORTED_LANGUAGE_CODES) {
    const searchParams = Promise.resolve({ lang, token: 'private-sample', intentId: 'secret' });
    const metadata = await generateMetadata({ searchParams });
    const canonical = String(metadata.alternates?.canonical);
    const url = new URL(canonical);
    expect(url.protocol).toBe('https:');
    expect(url.pathname).toBe('/about');
    expect(url.search).toBe(lang === 'en' ? '' : '?lang=' + lang);
    expect(entries.some((entry) => entry.url === canonical)).toBe(true);
    expect(metadata.openGraph?.url).toBe(canonical);
    expect(metadata.alternates?.languages?.[lang]).toBe(canonical);
    expect(JSON.stringify(metadata)).not.toContain('private-sample');
  }
});

test('manifest icons resolve to local images in the advertised sizes', async () => {
  const icons = manifest().icons ?? [];
  expect(icons.some((icon) => icon.purpose === 'maskable')).toBe(true);
  for (const icon of icons) {
    const png = await Bun.file(import.meta.dir + '/../../public' + icon.src).arrayBuffer();
    const view = new DataView(png);
    expect(view.getUint32(0)).toBe(0x89504e47);
    expect(icon.sizes).toBe(view.getUint32(16) + 'x' + view.getUint32(20));
  }
});
test('public WhatsApp links use the approved destination and the visible localized draft', () => {
  for (const language of SUPPORTED_LANGUAGE_CODES) {
    const entry = whatsappEntry(language, '15550100001');
    expect(whatsappEntry(language, '').send.href).toBe('#message');
    for (const { href, text } of [entry.send, entry.menu]) {
      const target = new URL(href);
      expect(target.origin).toBe('https://wa.me');
      expect(target.pathname).toBe('/15550100001');
      expect([...target.searchParams]).toEqual([['text', text]]);
      expect(detectMessageLocale(text, language === 'es' ? 'en' : 'es')).toBe(language);
    }
  }
  expect(whatsappEntry('es').send.text).toBe('¡Hola, Pasillo! Quiero enviar dinero.');
});
