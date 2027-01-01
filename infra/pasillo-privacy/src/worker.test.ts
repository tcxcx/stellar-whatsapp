import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'bun:test';
import { getLocaleBundle, SUPPORTED_LANGUAGE_CODES } from '@stellar-whatsapp/i18n';
import { renderLegalPageHtml } from '../../../apps/api/src/approval/pages';
import { renderGeneratedJson } from '../build';
import worker, { handlePrivacyWorkerRequest } from './worker';

const origin = 'https://pasillo-privacy.tomas-cordero-esp.workers.dev';

test('generated legal pages stay byte-for-byte identical to apps/api/src/approval/pages.ts', () => {
  const generatedPath = resolve(import.meta.dir, 'generated-pages.json');
  expect(readFileSync(generatedPath, 'utf8')).toBe(renderGeneratedJson());

  for (const slug of ['privacy', 'terms', 'data-deletion'] as const) {
    const defaultRes = handlePrivacyWorkerRequest(new Request(`${origin}/${slug}`));
    expect(defaultRes.status).toBe(200);
    expect(defaultRes.headers.get('content-type')).toBe('text/html; charset=UTF-8');
    expect(defaultRes.headers.get('x-frame-options')).toBe('DENY');
    expect(defaultRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(defaultRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(defaultRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(defaultRes.headers.get('cache-control')).toBe('no-store');
    expect(defaultRes.headers.get('x-robots-tag')).toBeNull();

    for (const lang of SUPPORTED_LANGUAGE_CODES) {
      const langRes = worker.fetch(new Request(`${origin}/${slug}?lang=${lang}`));
      expect(langRes.status).toBe(200);
      expect(langRes.headers.get('x-robots-tag')).toBeNull();
    }
  }
});

test('serves verified 3f7ad64 privacy HTML across default, localized, and trailing-slash requests', async () => {
  await Promise.all(
    (['privacy', 'terms', 'data-deletion'] as const).map(async (slug) => {
      const [defaultBody, trailingBody, ...localizedBodies] = await Promise.all([
        worker.fetch(new Request(`${origin}/${slug}`)).text(),
        worker.fetch(new Request(`${origin}/${slug}/`)).text(),
        ...SUPPORTED_LANGUAGE_CODES.map((lang) =>
          worker.fetch(new Request(`${origin}/${slug}?lang=${lang}`)).text()
        ),
      ]);
      expect(defaultBody).toBe(renderLegalPageHtml(slug, getLocaleBundle('en'), null));
      expect(trailingBody).toBe(defaultBody);
      for (const [index, lang] of SUPPORTED_LANGUAGE_CODES.entries()) {
        expect(localizedBodies[index]).toBe(renderLegalPageHtml(slug, getLocaleBundle(lang), lang));
      }
    })
  );

  const privacyHtml = await worker.fetch(new Request(`${origin}/privacy`)).text();
  expect(privacyHtml).toContain('January 1, 2027');
  expect(privacyHtml).toContain('Bluetooth');
  expect(privacyHtml).toContain('Google Gemini or OpenAI');
  expect(privacyHtml).toContain('tomas@bufi.tech');

  const regionalEs = await worker.fetch(new Request(`${origin}/privacy?lang=es-EC`)).text();
  expect(regionalEs).toBe(renderLegalPageHtml('privacy', getLocaleBundle('es'), 'es'));

  const unknownLang = await worker.fetch(new Request(`${origin}/privacy?lang=xx`)).text();
  expect(unknownLang).toBe(privacyHtml);
});

test('redirects root to /privacy, answers /health and HEAD, and fails closed on unknown routes and methods', async () => {
  const root = worker.fetch(new Request(`${origin}/`));
  expect(root.status).toBe(302);
  expect(root.headers.get('location')).toBe('/privacy');
  expect(root.headers.get('x-robots-tag')).toContain('noindex');

  const rootPt = worker.fetch(new Request(`${origin}/?lang=pt-BR`));
  expect(rootPt.status).toBe(302);
  expect(rootPt.headers.get('location')).toBe('/privacy?lang=pt');

  const headPrivacy = worker.fetch(new Request(`${origin}/privacy`, { method: 'HEAD' }));
  expect(headPrivacy.status).toBe(200);
  expect(headPrivacy.headers.get('content-type')).toBe('text/html; charset=UTF-8');
  expect(await headPrivacy.text()).toBe('');

  const health = worker.fetch(new Request(`${origin}/health`));
  expect(health.status).toBe(200);
  expect(health.headers.get('x-robots-tag')).toContain('noindex');
  expect(await health.json()).toEqual({ ok: true, service: 'pasillo-privacy', static: true });

  const notFound = worker.fetch(new Request(`${origin}/v1/wallet/overview`));
  expect(notFound.status).toBe(404);
  expect(notFound.headers.get('x-frame-options')).toBe('DENY');
  expect(notFound.headers.get('x-robots-tag')).toContain('noindex');

  const methodNotAllowed = worker.fetch(new Request(`${origin}/privacy`, { method: 'POST' }));
  expect(methodNotAllowed.status).toBe(405);
  expect(methodNotAllowed.headers.get('allow')).toBe('GET, HEAD');
});

test('wrangler.jsonc remains strictly isolated with zero bindings, migrations, secrets, or custom DNS routes', () => {
  const raw = readFileSync(resolve(import.meta.dir, '../wrangler.jsonc'), 'utf8');
  const config = Bun.JSONC.parse(raw) as Record<string, unknown>;
  expect(config.name).toBe('pasillo-privacy');
  expect(config.main).toBe('src/worker.ts');
  expect(config.workers_dev).toBe(true);
  expect(config.preview_urls).toBe(false);
  for (const forbidden of [
    'd1_databases',
    'durable_objects',
    'migrations',
    'services',
    'routes',
    'vars',
    'kv_namespaces',
    'r2_buckets',
    'ai',
    'assets',
    'triggers',
  ]) {
    expect(config[forbidden]).toBeUndefined();
  }
});
