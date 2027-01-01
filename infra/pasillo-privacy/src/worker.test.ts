import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'bun:test';
import { SUPPORTED_LANGUAGE_CODES } from '@stellar-whatsapp/i18n';
import {
  buildPrivacyPolicySpec,
  CONFIRMED_PRIVACY_CONTACT_EMAIL,
  parseContactEmail,
  renderGeneratedJson,
  renderPrivacyPageHtml,
} from '../build';
import worker, { handlePrivacyWorkerRequest } from './worker';

const origin = 'https://pasillo.link';

test('generated privacy HTML matches build.ts and omits broken legal links and unsupported promises', async () => {
  const generatedPath = resolve(import.meta.dir, 'generated-pages.json');
  expect(readFileSync(generatedPath, 'utf8')).toBe(renderGeneratedJson());

  const res = handlePrivacyWorkerRequest(new Request(`${origin}/privacy`));
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('text/html; charset=UTF-8');
  expect(res.headers.get('x-frame-options')).toBe('DENY');
  expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
  expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('x-robots-tag')).toBeNull();

  const html = await res.text();
  expect(html).toContain('<link rel="canonical" href="https://pasillo.link/privacy" />');
  expect(html).toContain('January 1, 2027');
  expect(html).toContain('Bluetooth');
  expect(html).toContain('Google Gemini or OpenAI');
  expect(html).toContain('without storing the photo in our database');
  expect(html).toContain('NSPrivacyTracking');
  expect(html).toContain('Pasillo logout');
  expect(html).toContain('processed manually by an operator');
  expect(html).toContain('withdrawn below one cent');
  expect(html).toContain('30 days');
  expect(html).toContain('<a href="/">Pasillo</a>');
  expect(html).toContain(CONFIRMED_PRIVACY_CONTACT_EMAIL);
  expect(html).toContain(`email ${CONFIRMED_PRIVACY_CONTACT_EMAIL}`);

  expect(html).not.toContain('href="/terms"');
  expect(html).not.toContain('href="/data-deletion"');
  expect(html).not.toContain('7 calendar days');
  expect(html).not.toContain('request access to');
});

test('supports trailing slash, localized titles, optional confirmed email, and HEAD requests', async () => {
  const defaultBody = await worker.fetch(new Request(`${origin}/privacy`)).text();
  const trailingBody = await worker.fetch(new Request(`${origin}/privacy/`)).text();
  expect(trailingBody).toBe(defaultBody);

  const spec = buildPrivacyPolicySpec();
  const localizedBodies = await Promise.all(
    SUPPORTED_LANGUAGE_CODES.map((lang) =>
      worker.fetch(new Request(`${origin}/privacy?lang=${lang}`)).text()
    )
  );
  for (const [index, lang] of SUPPORTED_LANGUAGE_CODES.entries()) {
    expect(localizedBodies[index]).toBe(renderPrivacyPageHtml(lang, spec));
  }

  const regionalEs = await worker.fetch(new Request(`${origin}/privacy?lang=es-EC`)).text();
  expect(regionalEs).toBe(renderPrivacyPageHtml('es', spec));

  const unknownLang = await worker.fetch(new Request(`${origin}/privacy?lang=xx`)).text();
  expect(unknownLang).toBe(defaultBody);

  const headRes = worker.fetch(new Request(`${origin}/privacy`, { method: 'HEAD' }));
  expect(headRes.status).toBe(200);
  expect(headRes.headers.get('content-type')).toBe('text/html; charset=UTF-8');
  expect(await headRes.text()).toBe('');

  const withEmail = renderPrivacyPageHtml('en', buildPrivacyPolicySpec('privacy@pasillo.link'));
  expect(withEmail).toContain('privacy@pasillo.link');
  const withoutEmail = renderPrivacyPageHtml('en', buildPrivacyPolicySpec(null));
  expect(withoutEmail).not.toContain(CONFIRMED_PRIVACY_CONTACT_EMAIL);
  expect(() => parseContactEmail('not-an-email')).toThrow();
});

test('fails closed on /terms, /data-deletion, root, unknown subpaths, and non-GET/HEAD methods', () => {
  for (const path of ['/', '/terms', '/data-deletion', '/privacy/extra', '/v1/wallet/overview']) {
    const res = worker.fetch(new Request(`${origin}${path}`));
    expect(res.status).toBe(404);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
  }

  const methodNotAllowed = worker.fetch(new Request(`${origin}/privacy`, { method: 'POST' }));
  expect(methodNotAllowed.status).toBe(405);
  expect(methodNotAllowed.headers.get('allow')).toBe('GET, HEAD');
});

test('wrangler.jsonc scopes deployment exclusively to pasillo.link/privacy with zero bindings or DNS changes', () => {
  const raw = readFileSync(resolve(import.meta.dir, '../wrangler.jsonc'), 'utf8');
  const config = Bun.JSONC.parse(raw) as Record<string, unknown>;
  expect(config.name).toBe('pasillo-privacy');
  expect(config.main).toBe('src/worker.ts');
  expect(config.workers_dev).toBe(false);
  expect(config.preview_urls).toBe(false);
  expect(config.routes).toEqual([
    { pattern: 'pasillo.link/privacy', zone_name: 'pasillo.link' },
    { pattern: 'pasillo.link/privacy/*', zone_name: 'pasillo.link' },
  ]);
  for (const forbidden of [
    'd1_databases',
    'durable_objects',
    'migrations',
    'services',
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
