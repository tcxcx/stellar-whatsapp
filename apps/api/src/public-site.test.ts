import { expect, test } from 'bun:test';
import { landingCopy, startWhatsapp, SUPPORTED_LANGUAGE_CODES } from '@stellar-whatsapp/i18n';
import { createApiApp } from './app';

const site = 'https://wallet.example';
const env = {
  ENVIRONMENT: 'production',
  PASILLO_WALLET_ORIGIN: site,
  PASILLO_WHATSAPP_NUMBER: '+15550100599',
  ASSETS: {
    async fetch(request: Request) {
      expect(request.url).toBe(site + '/wallet/');
      expect(request.headers.has('cookie')).toBe(false);
      return new Response(
        '<!doctype html><html lang="es"><head><title>Pasillo</title><meta name="description" content="es"></head><body><noscript>ES</noscript><script src="/wallet/app.js"></script></body></html>',
        { headers: { 'content-type': 'text/html' } }
      );
    },
  },
};
const app = createApiApp();
const get = (path: string) =>
  app.request(site + path, { headers: { Cookie: '__Host-pasillo-wallet=private' } }, env);

for (const lang of SUPPORTED_LANGUAGE_CODES) {
  test(`the ${lang} page without scripts shows magnetic payments and the film before security`, async () => {
    const html = await (await get('/wallet/?lang=' + lang)).text();
    const t = landingCopy[lang];
    const magnetic = html.indexOf(t.magnetic.title);
    const trailer = html.indexOf('/wallet/media/launch-v1.mp4');
    expect(magnetic).toBeGreaterThan(0);
    expect(html).toContain(t.magnetic.soon);
    expect(trailer).toBeGreaterThan(magnetic);
    expect(html.indexOf(t.safetyTitle)).toBeGreaterThan(trailer);
  });
}

test('index entries serve localized public metadata without exposing private parameters', async () => {
  const home = await get('/');
  expect(home.status).toBe(308);
  expect(new URL(home.headers.get('location')!, site).href).toBe(site + '/wallet/');
  const robots = await get('/robots.txt');
  expect(await robots.text()).toContain('Sitemap: ' + site + '/sitemap.xml');
  const sitemap = await (await get('/sitemap.xml')).text();
  expect(sitemap).not.toMatch(/\/(approve|claim|pay|onboard|v1|receipts)\//);
  for (const lang of SUPPORTED_LANGUAGE_CODES) {
    const canonical = site + '/wallet/?lang=' + lang;
    expect(sitemap).toContain('<loc>' + canonical + '</loc>');
    const res = await get('/wallet/?lang=' + lang);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('x-robots-tag')).toBeNull();
    const html = await res.text();
    expect(html).toContain(
      '<html lang="' + lang + '" dir="' + (lang === 'ar' ? 'rtl' : 'ltr') + '"'
    );
    expect(html).toContain('rel="canonical" href="' + canonical + '"');
    expect(html).toContain('property="og:url" content="' + canonical + '"');
    expect(html).toContain('property="og:image" content="' + site + '/wallet/media/share.png"');
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toContain('href="/manifest.webmanifest?lang=' + lang + '"');
    expect(html).toContain('https://wa.me/15550100599?text=');
    expect(html.match(/hreflang=/g)).toHaveLength(SUPPORTED_LANGUAGE_CODES.length + 1);
    const schema = JSON.parse(
      html.match(/<script type="application\/ld\+json">(.+?)<\/script>/s)?.[1] ?? '{}'
    );
    expect(schema).toMatchObject({
      '@type': 'WebSite',
      name: 'Pasillo',
      url: canonical,
      inLanguage: lang,
    });
    expect(html).toContain('<script src="/wallet/app.js"></script>');
    const manifest = await get('/manifest.webmanifest?lang=' + lang);
    expect(manifest.headers.get('content-type')).toContain('application/manifest+json');
    expect(await manifest.json()).toMatchObject({
      name: 'Pasillo',
      start_url: '/wallet/?lang=' + lang,
      lang,
    });
  }
});

test('the phone app gets the wallet alone, with the same rules and out of search engines', async () => {
  const page = '<!doctype html><script src="/wallet/phone.js"></script>';
  const asked: string[] = [];
  const phoneEnv = {
    ...env,
    ASSETS: {
      async fetch(request: Request) {
        asked.push(request.url);
        return new Response(page, { headers: { 'content-type': 'text/html' } });
      },
    },
  };
  const response = await app.request(site + '/wallet/phone?lang=pt&top=62', {}, phoneEnv);
  expect(await response.text()).toBe(page);
  expect(asked).toEqual([site + '/wallet/phone']);
  const policy = response.headers.get('content-security-policy');
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).toContain("connect-src 'self' wss://wallet.example;");
  expect(policy).toBe((await get('/wallet/')).headers.get('content-security-policy'));
  expect(response.headers.get('x-robots-tag')).toBe('noindex');
});

test('private queries, absent asset bindings and invalid public URLs never produce indexable wallet links', async () => {
  const hidden = await get('/wallet/?lang=en&token=doNotEcho&view=home');
  expect(hidden.headers.get('x-robots-tag')).toContain('noindex');
  expect(await hidden.text()).not.toContain('doNotEcho');
  const response = await app.request(
    site + '/wallet/?lang=en',
    {},
    { ...env, PASILLO_WHATSAPP_NUMBER: undefined }
  );
  const html = await response.text();
  expect(html).not.toContain('wa.me/');
  expect(html).not.toContain(startWhatsapp('en').send.text);
  expect(
    (
      await app.request(
        site + '/wallet/',
        {},
        { ...env, PASILLO_WALLET_ORIGIN: 'http://127.0.0.1' }
      )
    ).status
  ).toBe(503);
  expect((await app.request(site + '/wallet/', {}, { ...env, ASSETS: undefined })).status).toBe(
    503
  );
});
