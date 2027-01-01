import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'bun:test';
import { pasilloFaq, PRIVACY_CONTACT_EMAIL } from '../../../apps/api/src/support/faq';
import { STANDALONE_SUPPORT_CANONICAL_URL } from '../../../apps/api/src/support/page';
import worker, { handleSupportWorkerRequest } from './worker';

const origin = 'https://pasillo.link';
const publicChannelId = 'chn_pasillo_web_synth01';

test('unconfigured pasillo-support serves FAQ without ReplyUs script, broken links, or general-support email promises', async () => {
  const res = handleSupportWorkerRequest(new Request(`${origin}/support`), {
    ENVIRONMENT: 'production',
    REPLYUS_DESK_ORIGIN: 'https://desk.replyus.contact',
  });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('text/html; charset=UTF-8');
  expect(res.headers.get('x-frame-options')).toBe('DENY');
  expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
  expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  expect(res.headers.get('content-security-policy')).not.toContain('replyus');
  expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('x-robots-tag')).toBeNull();

  const html = await res.text();
  expect(html).toContain(`<link rel="canonical" href="${STANDALONE_SUPPORT_CANONICAL_URL}" />`);
  expect(html).toContain('<a href="https://pasillo.link/privacy">');
  expect(html).toContain('<a href="/">Pasillo</a>');
  expect(html).not.toContain('/wallet/');
  expect(html).not.toContain('widget.js');
  expect(html).not.toContain('href="/terms"');
  expect(html).not.toContain('href="/data-deletion"');

  const ticketPanel = html.match(/<section class="panel"[\s\S]*?<\/section>/)?.[0] ?? '';
  expect(ticketPanel).not.toContain(PRIVACY_CONTACT_EMAIL);
  expect(ticketPanel).not.toContain('mailto:');

  const privacySection = html.match(/<section class="contact"[\s\S]*?<\/section>/)?.[0] ?? '';
  expect(privacySection).toContain('Privacy requests only');
  expect(privacySection).toContain('not general support');
  expect(privacySection).toContain(PRIVACY_CONTACT_EMAIL);

  for (const item of pasilloFaq('en')) {
    expect(html).toContain(item.question);
  }
  expect(html).toContain('currently unavailable');
  expect(html).toContain('not yet live');
  expect(html).toContain('handled manually by an operator');
  expect(html).not.toMatch(/USDC|EURC|XLM|Soroban|7\s*calendar\s*days|auto-assigned|assigned\s+immediately/i);
});

test('supports trailing slash, path locales (/support/es), query locales, Accept-Language, and HEAD', async () => {
  const defaultBody = await worker.fetch(new Request(`${origin}/support`)).text();
  const trailingBody = await worker.fetch(new Request(`${origin}/support/`)).text();
  expect(trailingBody).toBe(defaultBody);

  for (const lang of ['en', 'es', 'pt', 'ar'] as const) {
    const pathRes = worker.fetch(new Request(`${origin}/support/${lang}`));
    expect(pathRes.status).toBe(200);
    const pathHtml = await pathRes.text();
    expect(pathHtml).toContain(`<html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}">`);
    expect(pathHtml).toContain(`href="/support/${lang}" aria-current="page"`);
    expect(pathHtml).not.toContain('?lang=');
    for (const item of pasilloFaq(lang)) {
      expect(pathHtml).toContain(item.question);
    }

    const queryHtml = await worker.fetch(new Request(`${origin}/support/?lang=${lang}`)).text();
    expect(queryHtml).toBe(pathHtml);
  }

  const regional = await worker
    .fetch(new Request(`${origin}/support/`, { headers: { 'accept-language': 'pt-BR,en;q=0.8' } }))
    .text();
  expect(regional).toContain('<html lang="pt" dir="ltr">');

  const headRes = worker.fetch(new Request(`${origin}/support`, { method: 'HEAD' }));
  expect(headRes.status).toBe(200);
  expect(headRes.headers.get('content-type')).toBe('text/html; charset=UTF-8');
  expect(await headRes.text()).toBe('');
});

test('embeds ReplyUs guest widget with tightly scoped CSP only when REPLYUS_PUBLIC_CHANNEL_ID and origin are valid', async () => {
  const res = worker.fetch(new Request(`${origin}/support/es`), {
    ENVIRONMENT: 'production',
    REPLYUS_DESK_ORIGIN: 'https://desk.replyus.contact',
    REPLYUS_PUBLIC_CHANNEL_ID: publicChannelId,
  });
  expect(res.status).toBe(200);
  const csp = res.headers.get('content-security-policy') ?? '';
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("script-src 'unsafe-inline' https://desk.replyus.contact");
  expect(csp).toContain('connect-src https://desk.replyus.contact');
  expect(csp).toContain("img-src 'self' data: https://desk.replyus.contact");
  expect(csp).toContain("frame-ancestors 'none'");
  const html = await res.text();
  expect(html).toContain('src="https://desk.replyus.contact/widget.js"');
  expect(html).toContain(`data-channel="${publicChannelId}"`);
  expect(html).toContain('data-name="Pasillo"');
  expect(html).toContain('data-locale="es"');
  expect(html).toContain('window.ReplyUs.open()');
  const ticketPanel = html.match(/<section class="panel"[\s\S]*?<\/section>/)?.[0] ?? '';
  expect(ticketPanel).not.toContain(PRIVACY_CONTACT_EMAIL);

  const badOrigin = worker.fetch(new Request(`${origin}/support`), {
    ENVIRONMENT: 'production',
    REPLYUS_DESK_ORIGIN: 'http://desk.replyus.contact',
    REPLYUS_PUBLIC_CHANNEL_ID: publicChannelId,
  });
  expect(badOrigin.status).toBe(200);
  expect(badOrigin.headers.get('content-security-policy')).not.toContain('replyus');
  expect(await badOrigin.text()).not.toContain('widget.js');
});

test('fails closed on unrelated routes, unknown subpaths, and non-GET/HEAD methods', () => {
  for (const path of [
    '/',
    '/privacy',
    '/terms',
    '/data-deletion',
    '/support/xx',
    '/support/en/extra',
    '/v1/wallet/support',
  ]) {
    const res = worker.fetch(new Request(`${origin}${path}`));
    expect(res.status).toBe(404);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
  }

  const postRes = worker.fetch(new Request(`${origin}/support`, { method: 'POST' }));
  expect(postRes.status).toBe(405);
  expect(postRes.headers.get('allow')).toBe('GET, HEAD');
});

test('wrangler.jsonc scopes pasillo-support strictly to pasillo.link/support with zero bindings, migrations, or secrets', () => {
  const raw = readFileSync(resolve(import.meta.dir, '../wrangler.jsonc'), 'utf8');
  const config = Bun.JSONC.parse(raw) as Record<string, unknown>;
  expect(config.name).toBe('pasillo-support');
  expect(config.main).toBe('src/worker.ts');
  expect(config.workers_dev).toBe(false);
  expect(config.preview_urls).toBe(false);
  expect(config.routes).toEqual([
    { pattern: 'pasillo.link/support', zone_name: 'pasillo.link' },
    { pattern: 'pasillo.link/support/*', zone_name: 'pasillo.link' },
  ]);
  expect(config.vars).toEqual({
    ENVIRONMENT: 'production',
    REPLYUS_DESK_ORIGIN: 'https://desk.replyus.contact',
  });
  for (const forbidden of [
    'd1_databases',
    'durable_objects',
    'migrations',
    'services',
    'kv_namespaces',
    'r2_buckets',
    'ai',
    'assets',
    'triggers',
    'ratelimits',
  ]) {
    expect(config[forbidden]).toBeUndefined();
  }
});
