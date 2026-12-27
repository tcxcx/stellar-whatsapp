import { expect, test } from 'bun:test';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { HARNESS_SIGNATURE_HEADER, signHmacPayload } from '@stellar-whatsapp/harness';
import { fxAlertConsent } from '@stellar-whatsapp/intelligence';
import { createApiApp, type ApiWorkerEnv } from '../app';
import { MOTORA_FX_SIGNATURE_HEADER, signMotoraFxRequest } from './stablefx';
import { signServiceRequest } from '../service-auth';

const now = () => new Date('2026-12-20T01:00:00.000Z');
const serviceKey = crypto.randomUUID();
const feedKey = crypto.randomUUID();
const config = {
  HARNESS_HMAC_SECRET: serviceKey,
  FX_RATES_WEBHOOK_SECRET: feedKey,
  FX_RATES_PAIRS: 'USD/MXN, EUR/USD',
  WHATSAPP_ACCESS_TOKEN: 'test-token',
  WHATSAPP_PHONE_NUMBER_ID: '12345',
  WHATSAPP_FX_ALERT_TEMPLATE: 'test_alert',
  WHATSAPP_FX_ALERT_LANGUAGE: 'es_MX',
  STELLAR_NETWORK: 'stellar-testnet',
};
const price = {
  baseCurrency: 'USD',
  quoteCurrency: 'MXN',
  rateMicros: 17_000_001,
  observedAt: now().toISOString(),
};
function client() {
  const store = createMemoryHarnessStore();
  const sent: string[] = [];
  const app = createApiApp({
    store,
    now,
    sendWhatsAppTemplateImpl: async (payload) => {
      sent.push(payload.to);
      return {
        ok: true,
        status: 200,
        messageId: 'wamid.fixture',
        responseBody: { messages: [{ id: 'wamid.fixture' }] },
      };
    },
  });
  const push = async (payload: unknown, options: { env?: ApiWorkerEnv; key?: string } = {}) => {
    const body = JSON.stringify(payload);
    const signature = await signHmacPayload(body, options.key ?? feedKey, now().getTime() / 1000);
    return app.request(
      '/v1/webhooks/fx-rates',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [HARNESS_SIGNATURE_HEADER]: signature.header,
        },
        body,
      },
      options.env ?? config
    );
  };
  return { app, push, store, sent };
}

test('only an independently configured FX feed can publish prices, and it receives no customer data', async () => {
  const { app, push } = client();
  expect((await push(price, { key: serviceKey })).status).toBe(401);
  const response = await push(price);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  for (const key of [
    'FX_RATES_WEBHOOK_SECRET',
    'FX_RATES_PAIRS',
    'WHATSAPP_ACCESS_TOKEN',
    'WHATSAPP_PHONE_NUMBER_ID',
    'WHATSAPP_FX_ALERT_TEMPLATE',
    'WHATSAPP_FX_ALERT_LANGUAGE',
  ] as const) {
    expect((await push(price, { env: { ...config, [key]: '' } })).status).toBe(503);
  }
  expect(
    (
      await push(price, {
        env: { ...config, FX_RATES_WEBHOOK_SECRET: serviceKey },
        key: serviceKey,
      })
    ).status
  ).toBe(503);
  const request = new Request('https://wallet.example/internal/alerts/evaluate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(price),
  });
  expect(
    (await app.fetch(await signServiceRequest(request.clone(), feedKey, now()), config)).status
  ).toBe(401);
  expect(
    (await app.fetch(await signServiceRequest(request, serviceKey, now()), config)).status
  ).toBe(200);
});

test('rate events use the configured direction, a recent observation and integer millionths', async () => {
  const { push } = client();
  for (const invalid of [
    { rateMicros: 0 },
    { rateMicros: -1 },
    { rateMicros: 1.9 },
    { rateMicros: '17000000' },
    { rateMicros: Number.MAX_SAFE_INTEGER + 1 },
    { currentRate: 17 },
    { observedAt: '2026-12-20T00:54:59.999Z' },
    { observedAt: '2026-12-20T01:00:31.000Z' },
    { baseCurrency: 'MXN' },
    { baseCurrency: 'MXN', quoteCurrency: 'USD' },
    { quoteCurrency: 'EUR' },
    { recipient: '15550100001' },
  ]) {
    expect((await push({ ...price, ...invalid })).status).toBe(400);
  }
});

test('a reused FX secret closes privileged service routes', async () => {
  const { app } = client();
  const mcp = new Request('https://wallet.example/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-workspace-id': 'personal',
      'x-actor-id': 'owner',
      'x-harness-scope': 'personal',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  const internal = await signServiceRequest(mcp, feedKey, now());
  expect((await app.fetch(internal, { ...config, HARNESS_HMAC_SECRET: feedKey })).status).toBe(503);
  const request = new Request('https://wallet.example/v1/audit?workspaceId=personal');
  const path = '/v1/fx/execute';
  const signature = await signMotoraFxRequest({
    secret: feedKey,
    method: 'POST',
    path,
    body: '{}',
    timestampSeconds: now().getTime() / 1000,
  });
  const execute = () =>
    app.request(
      path,
      { method: 'POST', headers: { [MOTORA_FX_SIGNATURE_HEADER]: signature }, body: '{}' },
      { ...config, STABLEFX_HMAC_SECRET: feedKey }
    );
  expect((await execute()).status).toBe(503);
  const signed = await signServiceRequest(request, feedKey, now());
  expect((await app.fetch(signed, { ...config, HARNESS_HMAC_SECRET: feedKey })).status).toBe(503);
});

test('alerts never follow a reassigned phone or a replacement passkey, and ignore prices before consent', async () => {
  const { store, push, sent } = client();
  const user = {
    customerId: 'owner',
    workspaceId: 'personal',
    whatsappUserId: '15550100001',
    displayName: 'Owner',
  };
  const wallet = await store.upsertCustomerWallet({
    ...user,
    stellarAddress: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
    stellarNetwork: 'stellar-testnet',
    stellarDeployed: true,
    arcNetwork: 'arc-testnet',
    arcAddress: '',
    arcDeployed: false,
    passkeyCredentialId: 'first',
    passkeyPublicKeySpki: 'first',
    passkeyRpId: 'wallet.example',
    passkeyCounter: 0,
    holdings: [],
  });
  const identity = {
    channel: 'whatsapp' as const,
    externalUserId: user.whatsappUserId,
    workspaceId: user.workspaceId,
    setActive: true,
  };
  await store.linkChannelIdentity({ ...identity, userId: user.customerId });
  const terms = {
    ...user,
    baseCurrency: price.baseCurrency,
    quoteCurrency: price.quoteCurrency,
    direction: 'below' as const,
    targetRateMicros: price.rateMicros,
    createdAt: price.observedAt,
  };
  await store.createFxRateAlert(terms);
  const row = await store.createFxRateAlert({
    ...terms,
    consentBinding: await fxAlertConsent(wallet, terms),
  });
  await push({ ...price, observedAt: new Date(now().getTime() - 1).toISOString() });
  await store.upsertCustomerWallet({ ...wallet, passkeyCredentialId: 'replacement' });
  await push(price);
  await store.upsertCustomerWallet(wallet);
  await store.linkChannelIdentity({ ...identity, userId: 'other' });
  await push(price);
  await store.linkChannelIdentity({ ...identity, userId: user.customerId });
  await store.upsertCustomerWallet({ ...wallet, whatsappUserId: '15550100002' });
  await push(price);
  expect(sent).toEqual([]);
  await store.upsertCustomerWallet(wallet);
  await push(price);
  expect(sent).toEqual([user.whatsappUserId]);
  expect((await store.listFxRateAlerts({ status: 'triggered' })).map((item) => item.id)).toEqual([
    row.id,
  ]);
});
