import { describe, expect, test } from 'bun:test';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { signHmacPayload, HARNESS_SIGNATURE_HEADER } from '@stellar-whatsapp/harness';
import { createApiApp } from './app';
import { signServiceRequest } from './service-auth';

describe('Relay receipts are separate from API calls', () => {
  const secret = crypto.randomUUID();
  const now = new Date('2026-04-20T18:14:00Z');
  const store = createMemoryHarnessStore();
  const harnessSecret = crypto.randomUUID();
  const app = createApiApp({ store, hmacSecret: harnessSecret, now: () => now });
  const env = {
    ENVIRONMENT: 'production',
    STELLAR_NETWORK: 'stellar-mainnet',
    TRANSACTION_RECEIPT_SECRET: secret,
  } as const;
  const receipt = {
    network: 'stellar-mainnet',
    txHash: 'cc'.repeat(32),
    status: 'confirmed',
    blockOrLedger: 901,
  };
  const request = (body: unknown = receipt, path = '/v1/webhooks/transactions') =>
    new Request('https://wallet.example' + path, { method: 'POST', body: JSON.stringify(body) });
  test('requires a fresh signed receipt for this endpoint and this network', async () => {
    const send = async (r: Request, key = secret, time = now) =>
      app.fetch(await signServiceRequest(r, key, time), env);
    const wrongKey = await send(request(), harnessSecret);
    expect(wrongKey.status).toBe(401);
    expect((await send(request(), secret, new Date(now.getTime() - 3600_000))).status).toBe(401);
    expect((await send(request({ ...receipt, network: 'stellar-testnet' }))).status).toBe(409);
    expect((await send(request({ ...receipt, txHash: 'pending' }))).status).toBe(400);
    expect(await store.getChainReceipt('stellar-mainnet', receipt.txHash)).toBeNull();
    const delivered = await send(request());
    expect(delivered.status).toBe(200);
    expect(await store.getChainReceipt('stellar-mainnet', receipt.txHash)).toMatchObject(receipt);
    expect((await send(request())).status).toBe(200);
  });
  test('production refuses a generic signed payload for any event source', async () => {
    const signed = await signHmacPayload(
      JSON.stringify(receipt),
      harnessSecret,
      Math.floor(now.getTime() / 1000)
    );
    for (const route of ['transactions', 'goldsky', 'stellar-events']) {
      const r = request(receipt, '/v1/webhooks/' + route);
      r.headers.set(HARNESS_SIGNATURE_HEADER, signed.header);
      expect(
        (
          await app.fetch(r, {
            ...env,
            GOLDSKY_WEBHOOK_SECRET: secret,
            STELLAR_WEBHOOK_SECRET: secret,
          })
        ).status
      ).toBe(401);
    }
  });
  test('a local shell value cannot enable a webhook missing a Worker binding', async () => {
    const old = process.env.GOLDSKY_WEBHOOK_SECRET;
    try {
      process.env.GOLDSKY_WEBHOOK_SECRET = secret;
      const r = request([], '/v1/webhooks/goldsky');
      r.headers.set('x-goldsky-secret', secret);
      const response = await app.fetch(r, env);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: 'HMAC_NOT_CONFIGURED' });
    } finally {
      if (old === undefined) delete process.env.GOLDSKY_WEBHOOK_SECRET;
      else process.env.GOLDSKY_WEBHOOK_SECRET = old;
    }
  });
  test('events for a different network cannot remove real history', async () => {
    const tombstone = {
      network: 'stellar-testnet' as const,
      tx_hash: 'fa'.repeat(32),
      removed: true,
      log_index: 11,
    };
    const r = request([tombstone], '/v1/webhooks/goldsky');
    r.headers.set('x-goldsky-secret', secret);
    expect((await app.fetch(r, { ...env, GOLDSKY_WEBHOOK_SECRET: secret })).status).toBe(200);
    expect(
      await store.isWalletCashflowRemoved({
        network: tombstone.network,
        txHash: tombstone.tx_hash,
        logIndex: tombstone.log_index,
      })
    ).toBe(false);
  });
});
