import { describe, expect, test } from 'bun:test';
import {
  ARC_MAINNET_FX_ESCROW,
  ARC_NATIVE_GAS_PRECOMPILE,
  ARC_TESTNET_FX_ESCROW,
  MOTORA_FX_SIGNATURE_HEADER,
  signMotoraFxRequest,
} from '@stellar-whatsapp/stablefx-client';
import { createFxApp } from './app';

const SAMPLE_STELLAR_WALLET = 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ';
const SAMPLE_ARC_WALLET = '0x1111111111111111111111111111111111111111';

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
    const quoteJson = (await signed.json()) as {
      ok: boolean;
      providerId: string;
      executionMode: string;
      minReceiveAmount: string;
      simulated: boolean;
      quote: { quoteId: string };
    };
    expect(quoteJson.ok).toBe(true);
    expect(quoteJson.quote.quoteId).toStartWith('sfx_q_');
    expect(quoteJson.providerId).toBe('simulated-rfq');
    expect(quoteJson.executionMode).toBe('simulated_rfq');
    expect(quoteJson.simulated).toBe(true);
    expect(Number.parseFloat(quoteJson.minReceiveAmount)).toBeGreaterThan(200);

    const execBody = JSON.stringify({
      quoteId: quoteJson.quote.quoteId,
      idempotencyKey: 'exec_idem_1',
    });
    const execSig = await signMotoraFxRequest({
      secret,
      method: 'POST',
      path: '/v1/fx/execute',
      body: execBody,
      timestampSeconds: nowSec,
    });
    const executed = await app.request('/v1/fx/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [MOTORA_FX_SIGNATURE_HEADER]: execSig,
      },
      body: execBody,
    });
    expect(executed.status).toBe(200);
    const execJson = (await executed.json()) as {
      ok: boolean;
      providerId: string;
      executionMode: string;
      simulated: boolean;
      trade: { status: string; quoteId: string };
    };
    expect(execJson.ok).toBe(true);
    expect(execJson.providerId).toBe('simulated-rfq');
    expect(execJson.executionMode).toBe('simulated_rfq');
    expect(execJson.simulated).toBe(true);
    expect(execJson.trade.status).toBe('settled');
    expect(execJson.trade.quoteId).toBe(quoteJson.quote.quoteId);
  });

  test('serves dynamic pairs for testnet and mainnet and rejects unsupported pairs and precompile entries', async () => {
    const app = createFxApp({
      mock: true,
      chainId: 5042002,
      registryOverlay: {
        assets: [
          {
            symbol: 'SGDC',
            address: '0x2222222222222222222222222222222222222222',
            decimals: 6,
            currency: 'SGD',
          },
          {
            symbol: 'PRECOMPILE',
            address: ARC_NATIVE_GAS_PRECOMPILE,
            decimals: 18,
            currency: 'USD',
          },
        ],
        pairs: [{ fromAsset: 'USDC', toAsset: 'SGDC' }],
      },
    });

    const testnetPairsRes = await app.request('/v1/fx/pairs?chainId=5042002');
    expect(testnetPairsRes.status).toBe(200);
    const testnetPairs = (await testnetPairsRes.json()) as {
      ok: boolean;
      chainId: number;
      fxEscrow: string;
      assets: Array<{ symbol: string }>;
      pairs: Array<{ id: string }>;
      rejectedEntries: Array<{ code: string }>;
    };
    expect(testnetPairs.ok).toBe(true);
    expect(testnetPairs.fxEscrow).toBe(ARC_TESTNET_FX_ESCROW);
    expect(testnetPairs.assets.some((asset) => asset.symbol === 'PHPC')).toBe(true);
    expect(testnetPairs.assets.some((asset) => asset.symbol === 'SGDC')).toBe(true);
    expect(testnetPairs.assets.some((asset) => asset.symbol === 'PRECOMPILE')).toBe(false);
    expect(
      testnetPairs.rejectedEntries.some((r) => r.code === 'NATIVE_GAS_PRECOMPILE_REJECTED')
    ).toBe(true);

    const mainnetPairsRes = await app.request('/v1/fx/pairs?chainId=5042');
    expect(mainnetPairsRes.status).toBe(200);
    const mainnetPairs = (await mainnetPairsRes.json()) as {
      ok: boolean;
      chainId: number;
      fxEscrow: string;
      assets: Array<{ symbol: string }>;
    };
    expect(mainnetPairs.fxEscrow).toBe(ARC_MAINNET_FX_ESCROW);
    expect(mainnetPairs.assets.some((asset) => asset.symbol === 'WARS')).toBe(true);
    expect(mainnetPairs.assets.some((asset) => asset.symbol === 'CIRBTC')).toBe(true);
    expect(mainnetPairs.assets.some((asset) => asset.symbol === 'PHPC')).toBe(false);

    const badChain = await app.request('/v1/fx/pairs?chainId=1');
    expect(badChain.status).toBe(400);

    const phpcQuote = await app.request('/v1/fx/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fromAsset: 'USDC',
        toAsset: 'PHPC',
        fromAmount: '100.00',
        chainId: 5042002,
      }),
    });
    expect(phpcQuote.status).toBe(200);

    const warsMainnetQuote = await app.request('/v1/fx/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fromAsset: 'USDC',
        toAsset: 'WARS',
        fromAmount: '100.00',
        chainId: 5042,
      }),
    });
    expect(warsMainnetQuote.status).toBe(200);

    const unsupportedCross = await app.request('/v1/fx/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fromAsset: 'PHPC',
        toAsset: 'ZARU',
        fromAmount: '100.00',
        chainId: 5042002,
      }),
    });
    expect(unsupportedCross.status).toBe(400);

    const wrongChainToken = await app.request('/v1/fx/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fromAsset: 'USDC',
        toAsset: 'WARS',
        fromAmount: '100.00',
        chainId: 5042002,
      }),
    });
    expect(wrongChainToken.status).toBe(400);
  });

  test('enforces explicit provider selection for arc-dex and stablefx', async () => {
    const app = createFxApp({ mock: true, chainId: 5042002 });

    const dexRes = await app.request('/v1/fx/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fromAsset: 'USDC',
        toAsset: 'EURC',
        fromAmount: '100.00',
        provider: 'arc-dex',
      }),
    });
    expect(dexRes.status).toBe(503);
    const dexJson = (await dexRes.json()) as {
      ok: boolean;
      code: string;
      providerUnavailable: boolean;
    };
    expect(dexJson.ok).toBe(false);
    expect(dexJson.providerUnavailable).toBe(true);
    expect(dexJson.code).toBe('PROVIDER_UNAVAILABLE');

    const stablefxRes = await app.request('/v1/fx/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fromAsset: 'USDC',
        toAsset: 'EURC',
        fromAmount: '100.00',
        provider: 'stablefx',
      }),
    });
    expect(stablefxRes.status).toBe(403);
    const stablefxJson = (await stablefxRes.json()) as { ok: boolean; code: string };
    expect(stablefxJson.code).toBe('KYB_REQUIRED');
  });

  test('runs stateful conversion routes with idempotency and unwind recovery', async () => {
    const app = createFxApp({ mock: true, chainId: 5042002 });

    const createPayload = {
      direction: 'stellar_to_arc_fx',
      fromAsset: 'USDC',
      toAsset: 'EURC',
      fromAmount: '300.00',
      idempotencyKey: 'http_conv_1',
      stellarWalletAddress: SAMPLE_STELLAR_WALLET,
      arcWalletAddress: SAMPLE_ARC_WALLET,
      authorizationRef: 'passkey_http_1',
    };

    const createRes = await app.request('/v1/fx/conversions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(createPayload),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      ok: boolean;
      idempotentReplay: boolean;
      conversion: { conversionId: string; status: string; syntheticAssetIssued: boolean };
    };
    expect(created.idempotentReplay).toBe(false);
    expect(created.conversion.status).toBe('authorized');
    expect(created.conversion.syntheticAssetIssued).toBe(false);

    const replayRes = await app.request('/v1/fx/conversions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(createPayload),
    });
    expect(replayRes.status).toBe(200);
    const replayed = (await replayRes.json()) as {
      idempotentReplay: boolean;
      conversion: { conversionId: string };
    };
    expect(replayed.idempotentReplay).toBe(true);
    expect(replayed.conversion.conversionId).toBe(created.conversion.conversionId);

    const advanceRes = await app.request(
      `/v1/fx/conversions/${created.conversion.conversionId}/advance`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'run_to_completion' }),
      }
    );
    expect(advanceRes.status).toBe(200);
    const completed = (await advanceRes.json()) as {
      ok: boolean;
      conversion: { status: string; fxTradeId?: string; syntheticAssetIssued: boolean };
    };
    expect(completed.conversion.status).toBe('completed');
    expect(completed.conversion.fxTradeId).toBeTruthy();
    expect(completed.conversion.syntheticAssetIssued).toBe(false);

    const fetchRes = await app.request(`/v1/fx/conversions/${created.conversion.conversionId}`);
    expect(fetchRes.status).toBe(200);
    const fetched = (await fetchRes.json()) as { conversion: { status: string } };
    expect(fetched.conversion.status).toBe('completed');

    const slippingApp = createFxApp({
      mock: true,
      chainId: 5042002,
      executionSlippageBps: 250,
    });
    const slipCreate = await slippingApp.request('/v1/fx/conversions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        direction: 'stellar_to_arc_fx',
        fromAsset: 'USDC',
        toAsset: 'PHPC',
        fromAmount: '120.00',
        maxSlippageBps: 50,
        idempotencyKey: 'http_conv_slip_1',
        stellarWalletAddress: SAMPLE_STELLAR_WALLET,
        arcWalletAddress: SAMPLE_ARC_WALLET,
        authorizationRef: 'passkey_slip_http',
      }),
    });
    const slipJson = (await slipCreate.json()) as { conversion: { conversionId: string } };
    const slipAdvance = await slippingApp.request(
      `/v1/fx/conversions/${slipJson.conversion.conversionId}/advance`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'run_to_completion' }),
      }
    );
    expect(slipAdvance.status).toBe(422);
    const slipFail = (await slipAdvance.json()) as {
      ok: boolean;
      code: string;
      conversion: { status: string };
    };
    expect(slipFail.code).toBe('CONVERSION_SLIPPAGE_EXCEEDED');
    expect(slipFail.conversion.status).toBe('failed_recoverable');

    const unwindRes = await slippingApp.request(
      `/v1/fx/conversions/${slipJson.conversion.conversionId}/advance`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'unwind_to_source' }),
      }
    );
    expect(unwindRes.status).toBe(200);
    const unwound = (await unwindRes.json()) as {
      conversion: { status: string; unwindTxHash?: string };
    };
    expect(unwound.conversion.status).toBe('unwound_to_source');
    expect(unwound.conversion.unwindTxHash).toStartWith('xlm_unwind_');
  });
});
