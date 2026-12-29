import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import { signServiceRequest } from '@stellar-whatsapp/harness';
import { signWhatsAppPayload } from '@stellar-whatsapp/whatsapp';
import { currencyArt, printedNotes } from '../apps/api/src/wallet/currency-art';
import { createUnifiedPasilloGateway } from './dev-pasillo';

const origin = 'https://wallet.example';
const offline = Object.assign(
  async () => {
    throw new Error('Unexpected external request');
  },
  { preconnect() {} }
);

test('local diagnostics identify missing bindings without printing secrets or claiming service health', () => {
  const key = crypto.randomUUID();
  const gateway = createUnifiedPasilloGateway({
    env: {
      AI_PROVIDER: 'openai',
      ANTHROPIC_API_KEY: key,
      WHATSAPP_ACCESS_TOKEN: key,
      WHATSAPP_APP_SECRET: key,
      WHATSAPP_PHONE_NUMBER_ID: 'test-id',
      STELLAR_LIVE_RPC: 'false',
      CHANNELS_API_KEY: key,
      DIDIT_API_KEY: key,
      DIDIT_WORKFLOW_ID: 'test',
    },
    dbPath: ':memory:',
    fetchImpl: offline,
  });
  try {
    expect(gateway.configuration).toMatchObject({
      WhatsApp: 'unavailable',
      AI: 'unavailable',
      'Stellar RPC': 'disabled',
      'Stellar relay': 'configured',
      'Arc submitter': 'unavailable',
      MoneyGram: 'unavailable',
      Didit: 'unavailable',
    });
    const printed = JSON.stringify(gateway.configuration);
    expect(printed).not.toContain(key);
    expect(printed).not.toMatch(/\b(live|simulated|ready)\b/i);
    expect(printed).toContain('Durable Objects');
  } finally {
    gateway.closeStore?.();
  }
});

test('the built wallet uses Worker metadata, private query handling and matching static files', async () => {
  const build = Bun.spawnSync(
    [
      process.execPath,
      '--no-env-file',
      join(import.meta.dir, '../prototypes/landing/export.ts'),
      '--assets',
    ],
    { env: {} }
  );
  expect(build.exitCode).toBe(0);
  const secret = crypto.randomUUID();
  const gateway = createUnifiedPasilloGateway({
    env: { PASILLO_WHATSAPP_NUMBER: '+15550100599', AUTH_SESSION_SECRET: secret },
    dbPath: ':memory:',
    publicUrl: origin,
    fetchImpl: offline,
  });
  const get = (path: string, init?: RequestInit) => gateway.fetch(new Request(origin + path, init));
  try {
    const config = await get('/v1/pasillo/config');
    expect(await config.json()).toEqual({ ok: true, whatsappNumber: '15550100599' });
    expect((await get('/')).headers.get('location')).toBe(origin + '/wallet/');
    expect((await get('/wallet/index.html')).status).toBe(308);
    const response = await get('/wallet/?lang=ar&token=private', {
      headers: { cookie: '__Host-pasillo-wallet=private-cookie' },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(response.headers.get('content-security-policy')).toContain('wss://wallet.example');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    const html = await response.text();
    expect(html).toContain('<html lang="ar" dir="rtl">');
    expect(html).toContain('rel="canonical" href="' + origin + '/wallet/?lang=ar"');
    expect(html).toContain('https://wa.me/15550100599?text=');
    expect(html).not.toContain(secret);
    expect(html).not.toMatch(/token=private|private-cookie/);
    const bundles = [
      ...html.matchAll(
        /(?:href|src)="(\/wallet\/app\.(?:js|css)\?[^"]+)" integrity="sha256-([^"]+)"/g
      ),
    ];
    expect(bundles).toHaveLength(2);
    await Promise.all(
      bundles.map(async ([, path, hash]) => {
        const resource = await get(path!);
        expect(resource.status).toBe(200);
        expect(resource.headers.get('content-type')).toMatch(/javascript|text\/css/);
        const bytes = await resource.arrayBuffer();
        expect(new Bun.CryptoHasher('sha256').update(bytes).digest('base64')).toBe(hash!);
      })
    );
    const assets = [
      '/favicon.ico',
      '/apple-touch-icon.png',
      '/icon-192.png',
      '/wallet/flight.js',
      '/wallet/fonts/manrope.woff2',
      '/wallet/media/brand.svg',
      '/wallet/media/launch-v1.webp',
      '/wallet/media/launch-v1-magnetic.webp',
      ...Object.keys(printedNotes).flatMap((code) => {
        const { note, flag } = currencyArt(code)!;
        return flag ? [note, flag] : [note];
      }),
    ];
    await Promise.all(
      assets.map(async (path) => {
        const file = await get(path, { method: 'HEAD' });
        expect(file.status).toBe(200);
        expect(Number(file.headers.get('content-length'))).toBeGreaterThan(0);
        expect(await file.text()).toBe('');
      })
    );
    const clip = '/wallet/media/first-es.mp4';
    const segment = await get(clip, { headers: { range: 'bytes=4-7' } });
    expect(segment.status).toBe(206);
    expect(segment.headers.get('content-type')).toContain('video/mp4');
    expect(segment.headers.get('content-range')).toMatch(/^bytes 4-7\/\d+$/);
    expect(await segment.text()).toBe('ftyp');
    expect((await get(clip, { headers: { range: 'bytes=9-3' } })).status).toBe(416);
    await Promise.all(
      ['/wallet/media/launch-v1.mp4', '/wallet/media/launch-v1-magnetic.mp4'].map(async (video) => {
        const start = await get(video, { headers: { range: 'bytes=0-63' } });
        expect(start.status).toBe(206);
        expect(start.headers.get('content-type')).toContain('video/mp4');
        expect(await start.text()).toMatch(/ftyp.*moov/s);
      })
    );
    const rejected = [
      '/.gitignore',
      '/_headers',
      '/wallet/app.js.map',
      '/wallet/client.ts',
      '/wallet/media/%2e%2e%2findex.html',
      '/wallet/%2findex.html',
      '/wallet/fake.mp4',
    ];
    await Promise.all(
      rejected.map(async (path) => {
        expect((await get(path)).status).toBe(404);
      })
    );
  } finally {
    gateway.closeStore?.();
  }
});

test('a signed read-only MCP caller can load the wallet app without gaining a write tool', async () => {
  const store = createSqliteHarnessStore();
  try {
    const key = crypto.randomUUID();
    const gateway = createUnifiedPasilloGateway({
      store,
      env: { HARNESS_HMAC_SECRET: key, STELLAR_LIVE_RPC: 'false' },
      fetchImpl: offline,
    });
    await store.createWorkspace({ id: 'branch', name: 'Branch', ownerUserId: 'owner' });
    const request = (method: string, params?: object) =>
      new Request(gateway.publicUrl + '/mcp?read_only=true', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-workspace-id': 'branch',
          'x-actor-id': 'owner',
          'x-harness-scope': 'workspace',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
    expect((await gateway.fetch(request('tools/list'))).status).toBe(401);
    const tools = await gateway.fetch(await signServiceRequest(request('tools/list'), key));
    const { result } = (await tools.json()) as { result: { tools: { name: string }[] } };
    expect(result.tools.map((tool) => tool.name)).toEqual(['search', 'describe', 'execute_read']);
    expect(result.tools[2]).toMatchObject({
      _meta: { ui: { resourceUri: 'ui://pasillo/app' } },
    });
    const resource = request('resources/read', { uri: 'ui://pasillo/app' });
    const response = await gateway.fetch(await signServiceRequest(resource, key));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const body = await response.text();
    expect(body).toContain('ui/initialize');
    expect(body).not.toContain(key);
  } finally {
    store.close();
  }
});

test('event routes use their Worker secrets and persist receipts in the supplied database', async () => {
  const db = createSqliteHarnessStore();
  try {
    const goldsky = crypto.randomUUID();
    const stellar = crypto.randomUUID();
    const receipts = crypto.randomUUID();
    const now = new Date('2026-12-04T10:00:00Z');
    const gateway = createUnifiedPasilloGateway({
      env: {
        ENVIRONMENT: 'production',
        STELLAR_NETWORK: 'stellar-testnet',
        STELLAR_LIVE_RPC: 'false',
        GOLDSKY_WEBHOOK_SECRET: goldsky,
        STELLAR_WEBHOOK_SECRET: stellar,
        TRANSACTION_RECEIPT_SECRET: receipts,
      },
      publicUrl: origin,
      d1: db.d1,
      now: () => now,
      fetchImpl: offline,
      dispatchOutboundWhatsApp: false,
    });
    const send = (path: string, secret: string, events: object[] = []) =>
      gateway.fetch(
        new Request(origin + '/v1/webhooks/' + path, {
          method: 'POST',
          headers: { 'x-webhook-secret': secret, 'content-type': 'application/json' },
          body: JSON.stringify(events),
        })
      );
    expect((await send('goldsky', stellar)).status).toBe(401);
    const removal = {
      network: 'stellar-testnet' as const,
      txHash: 'af'.repeat(32),
      logIndex: 12,
    };
    expect((await send('goldsky', goldsky, [{ ...removal, removed: true }])).status).toBe(200);
    expect(await db.isWalletCashflowRemoved(removal)).toBe(true);
    expect((await send('stellar-events', goldsky)).status).toBe(401);
    expect((await send('stellar-events', stellar)).status).toBe(200);
    const receipt = {
      network: 'stellar-testnet' as const,
      txHash: 'ba'.repeat(32),
      status: 'confirmed',
      blockOrLedger: 3,
    };
    const request = new Request(origin + '/v1/webhooks/transactions', {
      method: 'POST',
      body: JSON.stringify(receipt),
    });
    const result = await gateway.fetch(await signServiceRequest(request, receipts, now));
    expect(result.status).toBe(200);
    expect(await db.getChainReceipt(receipt.network, receipt.txHash)).toMatchObject(receipt);
  } finally {
    db.close();
  }
});

test('a signed WhatsApp login opens one wallet session that survives a local restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pasillo-gateway-'));
  const secret = crypto.randomUUID();
  const now = new Date('2026-12-02T10:00:00Z');
  const replies: string[] = [];
  const open = () =>
    createUnifiedPasilloGateway({
      env: {
        PASILLO_WALLET_ORIGIN: origin,
        WHATSAPP_APP_SECRET: secret,
        WHATSAPP_ACCESS_TOKEN: 'test-token',
        WHATSAPP_PHONE_NUMBER_ID: 'test-id',
        STELLAR_LIVE_RPC: 'false',
      },
      dbPath: join(dir, 'gateway.db'),
      fetchImpl: offline,
      now: () => now,
      async sendWhatsAppReplyImpl(payload) {
        replies.push(payload.text?.body ?? '');
        return { ok: true, status: 200, responseBody: {} };
      },
    });
  let gateway = open();
  try {
    const session = origin + '/v1/wallet/session';
    expect((await gateway.fetch(new Request(session))).status).toBe(401);
    const sender = '15550100001';
    await gateway.store.upsertCustomerWallet({
      customerId: 'wa_' + sender,
      workspaceId: 'gateway',
      whatsappUserId: sender,
      displayName: 'Test',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '',
      arcDeployed: false,
      passkeyCredentialId: 'test',
      passkeyPublicKeySpki: 'test',
      passkeyRpId: 'wallet.example',
      passkeyCounter: 0,
      holdings: [],
    });
    const message = {
      id: 'gateway.login.1',
      type: 'text',
      text: { body: 'Pasillo login es' },
      from: sender,
      timestamp: String(now.getTime() / 1000),
    };
    const body = JSON.stringify({ entry: [{ changes: [{ value: { messages: [message] } }] }] });
    const webhook = new Request(origin + '/v1/channels/whatsapp/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': await signWhatsAppPayload(body, secret),
      },
      body,
    });
    const acknowledgement = await gateway.fetch(webhook.clone());
    expect(acknowledgement.status).toBe(200);
    const code = replies[0]?.match(/[A-F0-9]{16}/)?.[0];
    expect(code).toBeDefined();
    expect(await acknowledgement.text()).not.toContain(code!);
    const redeem = () =>
      gateway.fetch(
        new Request(session, {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ code }),
        })
      );
    const connected = await redeem();
    expect(connected.status).toBe(200);
    const cookie = connected.headers.get('set-cookie')!.split(';')[0]!;
    gateway.closeStore!();
    gateway = open();
    expect((await redeem()).status).toBe(401);
    expect((await gateway.fetch(webhook)).status).toBe(200);
    expect(replies).toHaveLength(1);
    const restored = await gateway.fetch(new Request(session, { headers: { cookie } }));
    expect(await restored.json()).toMatchObject({ connected: true, balances: null });
    const events = await gateway.fetch(
      new Request(origin + '/v1/wallet/events', {
        headers: { origin, cookie, upgrade: 'websocket' },
      })
    );
    expect(events.status).toBe(503);
  } finally {
    gateway.closeStore?.();
    rmSync(dir, { recursive: true, force: true });
  }
});
