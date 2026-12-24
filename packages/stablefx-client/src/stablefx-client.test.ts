import { describe, expect, test } from 'bun:test';
import { createStableFxClient, signMotoraFxRequest, verifyMotoraFxSignature } from './index';

describe('@stellar-whatsapp/stablefx-client', () => {
  test('signs and verifies HMAC headers with replay protection', async () => {
    const secret = 'stablefx-hmac-secret-at-least-32-chars!!';
    const body = JSON.stringify({ fromAsset: 'EURC', toAsset: 'USDC', fromAmount: '200.00' });
    const nowSec = 1_760_000_000;

    const header = await signMotoraFxRequest({
      secret,
      method: 'POST',
      path: '/v1/fx/quote',
      body,
      timestampSeconds: nowSec,
    });

    expect(
      await verifyMotoraFxSignature({
        secret,
        header,
        method: 'POST',
        path: '/v1/fx/quote',
        body,
        nowSeconds: nowSec + 10,
      })
    ).toBe(true);

    expect(
      await verifyMotoraFxSignature({
        secret,
        header,
        method: 'POST',
        path: '/v1/fx/quote',
        body: `${body} `,
        nowSeconds: nowSec + 10,
      })
    ).toBe(false);

    expect(
      await verifyMotoraFxSignature({
        secret,
        header,
        method: 'POST',
        path: '/v1/fx/quote',
        body,
        nowSeconds: nowSec + 400,
      })
    ).toBe(false);
  });

  test('quotes and executes EURC to USDC StableFX on Arc Testnet in mock mode', async () => {
    const client = createStableFxClient({ mock: true, defaultChainId: 5042002 });
    const quote = await client.quote({
      fromAsset: 'EURC',
      toAsset: 'USDC',
      fromAmount: '200.00',
    });
    expect(quote.chainId).toBe(5042002);
    expect(quote.settlementNetwork).toBe('arc-testnet');
    expect(Number.parseFloat(quote.toAmount)).toBeGreaterThan(210);

    const trade = await client.execute({
      quoteId: quote.quoteId,
      idempotencyKey: 'idem_eur_ec_001',
    });
    expect(trade.status).toBe('settled');
    expect(trade.settlementTxHash).toMatch(/^0x[0-9a-f]{64}$/);
  });
});
