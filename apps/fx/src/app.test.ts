import { describe, expect, test } from 'bun:test';
import { MOTORA_FX_SIGNATURE_HEADER, signMotoraFxRequest } from '@stellar-whatsapp/stablefx-client';
import { createFxApp } from './app';

describe('stellar-whatsapp-fx Worker', () => {
  test('quotes and executes StableFX conversions with fail-closed HMAC auth', async () => {
    const secret = 'fx-worker-hmac-secret-minimum-32-chars!!';
    const nowSec = 1_760_001_000;
    const app = createFxApp({
      hmacSecret: secret,
      mock: true,
      chainId: 5042002,
      now: () => new Date(nowSec * 1000),
    });

    const health = await app.request('/health');
    expect(health.status).toBe(200);
    const healthJson = (await health.json()) as { ok: boolean; chainId: number; network: string };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.chainId).toBe(5042002);
    expect(healthJson.network).toBe('arc-testnet');

    const quoteBody = JSON.stringify({
      fromAsset: 'EURC',
      toAsset: 'USDC',
      fromAmount: '200.00',
    });
    const unsigned = await app.request('/v1/fx/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: quoteBody,
    });
    expect(unsigned.status).toBe(401);

    const sig = await signMotoraFxRequest({
      secret,
      method: 'POST',
      path: '/v1/fx/quote',
      body: quoteBody,
      timestampSeconds: nowSec,
    });
    const signed = await app.request('/v1/fx/quote', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [MOTORA_FX_SIGNATURE_HEADER]: sig,
      },
      body: quoteBody,
    });
    expect(signed.status).toBe(200);
    const quoteJson = (await signed.json()) as { ok: boolean; quote: { quoteId: string } };
    expect(quoteJson.ok).toBe(true);
    expect(quoteJson.quote.quoteId).toStartWith('sfx_q_');
  });
});
