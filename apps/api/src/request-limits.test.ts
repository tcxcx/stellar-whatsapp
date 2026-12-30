import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { expect, spyOn, test } from 'bun:test';
import { resolve } from 'node:path';
import { createApiApp } from './app';
import { requiresServiceAccess } from './service-auth';
import { bundledWorker } from './testing/worker';

/** Counts like the Workers binding. A call passes while the count for its key is below the limit. */
function counter(limit = 3000) {
  const counts = new Map<string, number>();
  return {
    async limit({ key, delta }: { key: string; delta: number }) {
      const count = counts.get(key) ?? 0;
      if (count >= limit) return { success: false };
      counts.set(key, count + delta);
      return { success: true };
    },
  };
}
const exhausted = counter(0);
const app = () => createApiApp({ store: createMemoryHarnessStore(), liveRpc: false });
const from = (address: string, headers: Record<string, string> = {}) => ({
  headers: { 'cf-connecting-ip': address, ...headers },
});

const unlimited = {
  'one answer for everybody that reads no storage': [
    '/',
    '/wallet',
    '/wallet/',
    '/wallet/index.html',
    '/wallet/phone',
    '/robots.txt',
    '/sitemap.xml',
    '/manifest.webmanifest',
    '/terms',
    '/privacy',
    '/data-deletion',
    '/.well-known/oauth-protected-resource',
    '/.well-known/stellar.toml',
    '/v1/pasillo/config',
    '/v1/corridors',
    '/v1/ramp/anchors',
  ],
  'signed events that one provider sends in bursts': [
    '/v1/channels/:channel/webhook',
    '/v1/kyc/didit/webhook',
    '/v1/webhooks/deposits',
    '/v1/webhooks/fx-events',
    '/v1/webhooks/fx-rates',
    '/v1/webhooks/goldsky',
    '/v1/webhooks/moneygram',
    '/v1/webhooks/ramp',
    '/v1/webhooks/stellar-events',
    '/v1/webhooks/transactions',
    '/v1/webhooks/treasury',
  ],
  'sealed links that WhatsApp downloads for every customer': ['/v1/receipts/:receiptFile'],
  'refused without a merchant signature before anything is read': [
    '/v1/merchant/charges',
    '/v1/merchant/charges/:id/pay',
    '/v1/merchant/charges/:id/cancel',
    '/v1/merchant/charges/:id/refund',
    '/v1/merchant/charges/:id/refund/complete',
    '/v1/merchant/pay-code',
    '/v1/merchant/webhooks',
    '/v1/merchant/reports/sales',
    '/v1/merchant/reports/payouts',
    '/v1/merchant/reports/schedules',
  ],
};

test('every public route has a limit, or a reason to have none', async () => {
  const api = app();
  const wrong: string[] = [];
  const free = new Set(Object.values(unlimited).flat());
  for (const { method, path } of api.routes) {
    const url = path.replace(/:\w+/g, 'x');
    if (method === 'ALL' || path.endsWith('*') || requiresServiceAccess(method, url)) continue;
    const res = await api.request(
      url,
      { method, ...from('203.0.113.9') },
      { REQUEST_LIMITS: exhausted }
    );
    if ((res.status === 429) === free.has(path)) wrong.push(`${method} ${path} ${res.status}`);
  }
  expect(wrong).toEqual([]);
});

test('hammering one approval link blocks only that link, for that visitor', async () => {
  const api = app();
  const env = { REQUEST_LIMITS: counter() };
  const prepare = async (intent: string, address: string) =>
    (await api.request(`/v1/approvals/${intent}/prepare?token=x`, from(address), env)).status;
  for (let i = 0; i < 30; i++) expect(await prepare('int_1', '203.0.113.9')).toBe(404);
  expect(await prepare('int_1', '203.0.113.9')).toBe(429);
  expect(await prepare('int_2', '203.0.113.9')).toBe(404);
  expect(await prepare('int_1', '198.51.100.4')).toBe(404);
});

test('a refusal says when to come back, and does not look like a final answer to a payment', async () => {
  const res = await app().request(
    '/v1/wallet/actions',
    { method: 'POST' },
    { REQUEST_LIMITS: exhausted }
  );
  expect(res.status).toBe(429);
  expect(res.headers.get('retry-after')).toBe('60');
  expect(await res.json()).toEqual({
    ok: false,
    error: 'Too many requests. Please wait a minute and try again.',
  });
});

test.each([
  ['token', '/mcp', 120, (value: string) => ({ authorization: 'Bearer ' + value })],
  [
    'wallet session',
    '/v1/wallet/activity',
    300,
    (value: string) => ({ cookie: '__Host-pasillo-wallet=' + value.repeat(64) }),
  ],
] as const)(
  'one %s has one allowance, whatever address it comes from',
  async (_, path, allowance, credential) => {
    const api = app();
    const env = { REQUEST_LIMITS: counter() };
    const ask = async (who: string, i: number) =>
      (await api.request(path, from('203.0.113.' + i, credential(who)), env)).status;
    for (let i = 0; i < allowance; i++) expect(await ask('a', i)).not.toBe(429);
    expect(await ask('a', 999)).toBe(429);
    expect(await ask('b', 999)).not.toBe(429);
  }
);

test('inventing a new token for every request does not escape the limit', async () => {
  const api = app();
  const env = { REQUEST_LIMITS: counter() };
  const ask = async (address: string) =>
    (
      await api.request(
        '/mcp',
        {
          method: 'POST',
          ...from(address, { authorization: 'Bearer ' + crypto.randomUUID() }),
        },
        env
      )
    ).status;
  // One home or phone holds a whole /64 of addresses.
  for (let i = 0; i < 3000; i++) await ask('2001:db8:1:2::' + i.toString(16));
  expect(await ask('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(429);
  expect(await ask('2001:db8:1:3::1')).toBe(401);
});

test.each([
  ['refuses to work', { limit: () => Promise.reject(new Error('limiter down')) }],
  ['never answers', { limit: () => new Promise<never>(() => {}) }],
  ['is missing from the deployment', undefined],
])('a limiter that %s lets customers through and tells the operator', async (_, limiter) => {
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  try {
    const res = await app().request('/v1/approvals/int_1/prepare?token=x', from('203.0.113.9'), {
      ENVIRONMENT: 'production',
      REQUEST_LIMITS: limiter,
    });
    expect(res.status).toBe(404);
    const lines = logged.mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(lines).toContainEqual(
      expect.objectContaining({ event: 'request_limit_unavailable', group: 'approvals' })
    );
  } finally {
    logged.mockRestore();
  }
});

test('the deployed configuration enforces the table', async () => {
  const config = Bun.JSONC.parse(
    await Bun.file(resolve(import.meta.dir, '../wrangler.jsonc')).text()
  ) as { ratelimits: { name: string; namespace_id: string; simple: object }[] };
  const { Miniflare, convertV4MiniflareOptions, script } = await bundledWorker(
    `export { default } from './index';`,
    import.meta.dir
  );
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      cf: false,
      script,
      compatibilityDate: '2026-03-01',
      compatibilityFlags: ['nodejs_compat'],
      ratelimits: Object.fromEntries(config.ratelimits.map(({ name, ...rest }) => [name, rest])),
      d1Databases: ['DB'],
    })
  );
  try {
    const url = new URL('/v1/approvals/int_1/prepare?token=x', await mf.ready);
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await fetch(url)).status);
    expect(statuses.slice(0, 30)).not.toContain(429);
    expect(statuses.at(-1)).toBe(429);
  } finally {
    await mf.dispose();
  }
}, 30_000);
