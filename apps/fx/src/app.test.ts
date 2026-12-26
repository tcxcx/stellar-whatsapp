import { describe, expect, test } from 'bun:test';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import {
  ARC_MAINNET_FX_ESCROW,
  ARC_NATIVE_GAS_PRECOMPILE,
  ARC_TESTNET_FX_ESCROW,
  type CrossChainBridgeAdapter,
  getCanonicalArcRegistry,
  MOTORA_FX_SIGNATURE_HEADER,
  resolveAssetUsdReferenceRate,
  signMotoraFxRequest,
} from '@stellar-whatsapp/stablefx-client';
import { createFxApp } from './app';

const SAMPLE_STELLAR_WALLET = 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ';
const SAMPLE_ARC_WALLET = '0x1111111111111111111111111111111111111111';
const TEST_DEX_API_URL = 'https://dex.arc.test';

function createTestDexFetch(options?: {
  readonly now?: () => Date;
  readonly executionSlippageBps?: number;
}): typeof fetch {
  let seq = 0;
  const quotes = new Map<string, { toAmount: string; decimals: number }>();
  const nowFn = options?.now ?? (() => new Date());
  const slippageBps = options?.executionSlippageBps ?? 0;

  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (url.endsWith('/quote')) {
      seq += 1;
      const chainId = (body['chainId'] === 5042 ? 5042 : 5042002) as 5042 | 5042002;
      const fromSymbol = String(body['fromAsset']);
      const toSymbol = String(body['toAsset']);
      const fromAmount = Number.parseFloat(String(body['fromAmount']));
      const registry = getCanonicalArcRegistry(chainId, nowFn);
      const fromEntry = registry.assets[fromSymbol]!;
      const toEntry = registry.assets[toSymbol]!;
      const fromUsd = resolveAssetUsdReferenceRate(fromEntry) ?? 1;
      const toUsd = resolveAssetUsdReferenceRate(toEntry) ?? 1;
      const grossOut = fromAmount * (fromUsd / toUsd) * 0.9985;
      const precision = toEntry.decimals === 8 ? 8 : 2;
      const toAmount = grossOut.toFixed(precision);
      const maxSlippageBps = Number(body['maxSlippageBps'] ?? 50);
      const minAmountOut = (grossOut * (1 - maxSlippageBps / 10_000)).toFixed(precision);
      const quoteId = `sfx_q_dex_${seq}`;
      quotes.set(quoteId, { toAmount, decimals: toEntry.decimals });
      return new Response(
        JSON.stringify({
          quoteId,
          toAmount,
          minAmountOut,
          rate: (grossOut / fromAmount).toFixed(6),
          feeAmount: (fromAmount * 0.0015).toFixed(2),
          expiresAt: new Date(nowFn().getTime() + 60_000).toISOString(),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    seq += 1;
    const quoteId = String(body['quoteId']);
    const saved = quotes.get(quoteId);
    const baseOut = saved ? Number.parseFloat(saved.toAmount) : 100;
    const precision = saved?.decimals === 8 ? 8 : 2;
    const amountOut = (baseOut * (1 - slippageBps / 10_000)).toFixed(precision);
    return new Response(
      JSON.stringify({
        tradeId: `dex_t_${seq}`,
        status: 'settled',
        amountOut,
        txHash: `0x${String(seq).padStart(64, 'e')}`,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as unknown as typeof fetch;
}

function createTestBridgeAdapter(): CrossChainBridgeAdapter {
  let seq = 0;
  return {
    async submitBurn(input) {
      seq += 1;
      return {
        txHash:
          input.existingTxHash ??
          (input.direction === 'stellar_to_arc_fx'
            ? `xlm_burn_${String(seq).padStart(16, '0')}`
            : `0x${String(seq).padStart(64, 'a')}`),
      };
    },
    async fetchAttestation() {
      seq += 1;
      return {
        attestationHash: `0x${String(seq).padStart(64, 'b')}`,
        cctpNonce: String(seq),
      };
    },
    async mintDestination(input) {
      seq += 1;
      return {
        txHash:
          input.direction === 'stellar_to_arc_fx'
            ? `0x${String(seq).padStart(64, 'c')}`
            : `xlm_mint_${String(seq).padStart(16, '0')}`,
        mode: 'live_onchain',
      };
    },
    async unwindToSource(input) {
      seq += 1;
      return {
        txHash:
          input.direction === 'stellar_to_arc_fx'
            ? `xlm_unwind_${String(seq).padStart(16, '0')}`
            : `0x${String(seq).padStart(64, 'd')}`,
      };
    },
  };
}

describe('stellar-whatsapp-fx Worker', () => {
  test('quotes and executes Arc DEX conversions with fail-closed HMAC auth', async () => {
    const secret = 'fx-worker-hmac-secret-minimum-32-chars!!';
    const nowSec = 1_760_001_000;
    const now = () => new Date(nowSec * 1000);
    const app = createFxApp({
      hmacSecret: secret,
      chainId: 5042002,
      dexApiUrl: TEST_DEX_API_URL,
      fetchImpl: createTestDexFetch({ now }),
      now,
    });

    const health = await app.request('/health');
    expect(health.status).toBe(200);
    const healthJson = (await health.json()) as {
      ok: boolean;
      chainId: number;
      network: string;
      providers: string[];
    };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.chainId).toBe(5042002);
    expect(healthJson.network).toBe('arc-testnet');
    expect(healthJson.providers).toContain('lifi');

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
      quote: { quoteId: string };
    };
    expect(quoteJson.ok).toBe(true);
    expect(quoteJson.quote.quoteId).toStartWith('sfx_q_');
    expect(quoteJson.providerId).toBe('arc-dex');
    expect(quoteJson.executionMode).toBe('permissionless_dex');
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
      trade: { status: string; quoteId: string };
    };
    expect(execJson.ok).toBe(true);
    expect(execJson.providerId).toBe('arc-dex');
    expect(execJson.executionMode).toBe('permissionless_dex');
    expect(execJson.trade.status).toBe('settled');
    expect(execJson.trade.quoteId).toBe(quoteJson.quote.quoteId);
  });

  test('serves dynamic pairs for testnet and mainnet and rejects unsupported pairs and precompile entries', async () => {
    const app = createFxApp({
      chainId: 5042002,
      dexApiUrl: TEST_DEX_API_URL,
      fetchImpl: createTestDexFetch(),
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
    const app = createFxApp({ chainId: 5042002 });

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
    const app = createFxApp({
      chainId: 5042002,
      dexApiUrl: TEST_DEX_API_URL,
      fetchImpl: createTestDexFetch(),
      bridgeAdapter: createTestBridgeAdapter(),
    });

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
      chainId: 5042002,
      dexApiUrl: TEST_DEX_API_URL,
      fetchImpl: createTestDexFetch({ executionSlippageBps: 250 }),
      bridgeAdapter: createTestBridgeAdapter(),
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

  test('persists conversions durably across separate createFxApp instances sharing one HarnessStore', async () => {
    const sharedStore = createMemoryHarnessStore();
    const sharedDexFetch = createTestDexFetch();
    const appBeforeRestart = createFxApp({
      chainId: 5042002,
      store: sharedStore,
      dexApiUrl: TEST_DEX_API_URL,
      fetchImpl: sharedDexFetch,
      bridgeAdapter: createTestBridgeAdapter(),
    });

    const payload = {
      direction: 'stellar_to_arc_fx',
      fromAsset: 'USDC',
      toAsset: 'EURC',
      fromAmount: '150.00',
      idempotencyKey: 'durable_conv_restart_1',
      stellarWalletAddress: SAMPLE_STELLAR_WALLET,
      arcWalletAddress: SAMPLE_ARC_WALLET,
      authorizationRef: 'passkey_durable_1',
    };

    const createRes = await appBeforeRestart.request('/v1/fx/conversions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      ok: boolean;
      idempotentReplay: boolean;
      conversion: { conversionId: string; status: string };
    };
    expect(created.idempotentReplay).toBe(false);
    expect(created.conversion.status).toBe('authorized');

    const appAfterRestart = createFxApp({
      chainId: 5042002,
      store: sharedStore,
      dexApiUrl: TEST_DEX_API_URL,
      fetchImpl: sharedDexFetch,
      bridgeAdapter: createTestBridgeAdapter(),
    });

    const getRes = await appAfterRestart.request(
      `/v1/fx/conversions/${created.conversion.conversionId}`
    );
    expect(getRes.status).toBe(200);
    const fetched = (await getRes.json()) as {
      ok: boolean;
      conversion: { conversionId: string; status: string };
    };
    expect(fetched.conversion.conversionId).toBe(created.conversion.conversionId);
    expect(fetched.conversion.status).toBe('authorized');

    const replayRes = await appAfterRestart.request('/v1/fx/conversions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(replayRes.status).toBe(200);
    const replayed = (await replayRes.json()) as {
      idempotentReplay: boolean;
      conversion: { conversionId: string };
    };
    expect(replayed.idempotentReplay).toBe(true);
    expect(replayed.conversion.conversionId).toBe(created.conversion.conversionId);

    const advanceRes = await appAfterRestart.request(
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
      conversion: { status: string; actualReceivedAmount?: string };
    };
    expect(completed.conversion.status).toBe('completed');
    expect(completed.conversion.actualReceivedAmount).toBeTruthy();

    const readBackRes = await appBeforeRestart.request(
      `/v1/fx/conversions/${created.conversion.conversionId}`
    );
    expect(readBackRes.status).toBe(200);
    const readBack = (await readBackRes.json()) as {
      conversion: { status: string; actualReceivedAmount?: string };
    };
    expect(readBack.conversion.status).toBe('completed');
    expect(readBack.conversion.actualReceivedAmount).toBe(
      completed.conversion.actualReceivedAmount
    );
  });

  test('runs live Iris v2 CCTP attestation flow with sourceBurnTxHash and pending-gas honesty when sponsor key is omitted', async () => {
    const sharedStore = createMemoryHarnessStore();
    const seenIrisUrls: string[] = [];
    const sampleBurnTxHash = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
    const sampleMessageHex = `0x${'11'.repeat(64)}`;
    const sampleAttestationHex = `0x${'22'.repeat(65)}`;

    const dexFetch = createTestDexFetch();
    const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith(TEST_DEX_API_URL)) {
        return dexFetch(input, init);
      }
      seenIrisUrls.push(url);
      if (url.includes('/v2/messages/27')) {
        return new Response(
          JSON.stringify({
            messages: [
              {
                status: 'complete',
                eventNonce: '987654321',
                message: sampleMessageHex,
                attestation: sampleAttestationHex,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const app = createFxApp({
      chainId: 5042002,
      store: sharedStore,
      dexApiUrl: TEST_DEX_API_URL,
      fetchImpl: mockFetch,
    });

    const missingHashCreate = await app.request('/v1/fx/conversions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        direction: 'stellar_to_arc_fx',
        fromAsset: 'USDC',
        toAsset: 'EURC',
        fromAmount: '50.00',
        idempotencyKey: 'live_cctp_missing_hash',
        stellarWalletAddress: SAMPLE_STELLAR_WALLET,
        arcWalletAddress: SAMPLE_ARC_WALLET,
        authorizationRef: 'passkey_live_missing',
      }),
    });
    expect(missingHashCreate.status).toBe(201);
    const missingHashJson = (await missingHashCreate.json()) as {
      conversion: { conversionId: string };
    };
    const missingHashAdvance = await app.request(
      `/v1/fx/conversions/${missingHashJson.conversion.conversionId}/advance`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'run_to_completion' }),
      }
    );
    expect(missingHashAdvance.status).toBe(502);
    const missingHashError = (await missingHashAdvance.json()) as {
      code: string;
      error: string;
    };
    expect(missingHashError.code).toBe('CONVERSION_BRIDGE_FAILED');
    expect(missingHashError.error).toContain('LIVE_BURN_REQUIRES_PASSKEY_TX_HASH');

    const createRes = await app.request('/v1/fx/conversions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        direction: 'stellar_to_arc_fx',
        fromAsset: 'USDC',
        toAsset: 'EURC',
        fromAmount: '200.00',
        idempotencyKey: 'live_cctp_with_hash',
        stellarWalletAddress: SAMPLE_STELLAR_WALLET,
        arcWalletAddress: SAMPLE_ARC_WALLET,
        authorizationRef: 'passkey_live_1',
        sourceBurnTxHash: sampleBurnTxHash,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      conversion: { conversionId: string; sourceBurnTxHash?: string };
    };
    expect(created.conversion.sourceBurnTxHash).toBe(sampleBurnTxHash);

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
      conversion: {
        status: string;
        sourceTxHash?: string;
        sourceBurnTxHash?: string;
        attestationHash?: string;
        cctpNonce?: string;
        destinationMintTxHash?: string;
        destinationMintMode?: string;
        syntheticAssetIssued: boolean;
      };
    };
    expect(completed.ok).toBe(true);
    expect(completed.conversion.status).toBe('completed');
    expect(completed.conversion.sourceTxHash).toBe(sampleBurnTxHash);
    expect(completed.conversion.sourceBurnTxHash).toBe(sampleBurnTxHash);
    expect(completed.conversion.attestationHash).toBe(sampleAttestationHex);
    expect(completed.conversion.cctpNonce).toBe('987654321');
    expect(completed.conversion.destinationMintTxHash).toBe('attested_pending_arc_gas:987654321');
    expect(completed.conversion.destinationMintMode).toBe('attested_pending_arc_gas');
    expect(completed.conversion.syntheticAssetIssued).toBe(false);
    expect(
      seenIrisUrls.some((u) =>
        u.includes(`iris-api-sandbox.circle.com/v2/messages/27?transactionHash=${sampleBurnTxHash}`)
      )
    ).toBe(true);

    const envControlledApp = createFxApp({
      chainId: 5042002,
      store: sharedStore,
      dexApiUrl: TEST_DEX_API_URL,
      fetchImpl: mockFetch,
    });
    const envCreateReq = new Request('http://localhost/v1/fx/conversions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        direction: 'stellar_to_arc_fx',
        fromAsset: 'USDC',
        toAsset: 'EURC',
        fromAmount: '75.00',
        idempotencyKey: 'live_cctp_via_env_binding',
        stellarWalletAddress: SAMPLE_STELLAR_WALLET,
        arcWalletAddress: SAMPLE_ARC_WALLET,
        authorizationRef: 'passkey_env_live_1',
        sourceBurnTxHash: sampleBurnTxHash,
      }),
    });
    const envCreateRes = await envControlledApp.fetch(envCreateReq, {
      CCTP_LIVE: 'true',
      ARC_SPONSOR_PRIVATE_KEY: 'invalid-non-hex-key',
    });
    expect(envCreateRes.status).toBe(201);
    const envCreated = (await envCreateRes.json()) as {
      conversion: { conversionId: string };
    };
    const envAdvanceRes = await envControlledApp.fetch(
      new Request(
        `http://localhost/v1/fx/conversions/${envCreated.conversion.conversionId}/advance`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'run_to_completion' }),
        }
      ),
      {
        CCTP_LIVE: 'true',
        ARC_SPONSOR_PRIVATE_KEY: 'invalid-non-hex-key',
      }
    );
    expect(envAdvanceRes.status).toBe(200);
    const envCompleted = (await envAdvanceRes.json()) as {
      conversion: { destinationMintMode?: string; destinationMintTxHash?: string };
    };
    expect(envCompleted.conversion.destinationMintMode).toBe('attested_pending_arc_gas');
    expect(envCompleted.conversion.destinationMintTxHash).toBe(
      'attested_pending_arc_gas:987654321'
    );
  });

  test('routes explicit provider=lifi and LIFI_ENABLED auto-routing with fallback to arc-dex', async () => {
    const seenUrls: string[] = [];
    const seenApiKeys: Array<string | null> = [];
    const dexFetch = createTestDexFetch();
    const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith(TEST_DEX_API_URL)) {
        return dexFetch(input, init);
      }
      seenUrls.push(url);
      seenApiKeys.push(new Headers(init?.headers).get('x-lifi-api-key'));
      if (url.includes('0x5048504300000000000000000000000005042002')) {
        return new Response(
          JSON.stringify({ message: 'No available quotes for the requested transfer' }),
          { status: 404, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          id: 'lifi-arc-quote-1',
          tool: 'fly',
          action: {
            fromAmount: '100000000',
            fromChainId: 5042002,
            toChainId: 5042002,
          },
          estimate: {
            toAmount: '101130129',
            toAmountMin: '100624478',
            approvalAddress: '0xFf70F4A1d11995621854F3692acF286d8aCd04b2',
          },
          transactionRequest: {
            to: '0xFf70F4A1d11995621854F3692acF286d8aCd04b2',
            data: '0x5fd9ae2e',
            value: '0x0',
            chainId: 5042002,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const app = createFxApp({
      chainId: 5042002,
      dexApiUrl: TEST_DEX_API_URL,
      fetchImpl: mockFetch,
    });

    const offlineAuto = await app.request('/v1/fx/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fromAsset: 'USDC',
        toAsset: 'EURC',
        fromAmount: '100.00',
      }),
    });
    expect(offlineAuto.status).toBe(200);
    const offlineJson = (await offlineAuto.json()) as { providerId: string };
    expect(offlineJson.providerId).toBe('arc-dex');
    expect(seenUrls).toHaveLength(0);

    const explicitLiFi = await app.request('/v1/fx/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fromAsset: 'USDC',
        toAsset: 'EURC',
        fromAmount: '100.00',
        provider: 'lifi',
      }),
    });
    expect(explicitLiFi.status).toBe(200);
    const lifiJson = (await explicitLiFi.json()) as {
      ok: boolean;
      providerId: string;
      executionMode: string;
      quote: { quoteId: string; toAmount: string; metadata?: { tool?: string } };
    };
    expect(lifiJson.ok).toBe(true);
    expect(lifiJson.providerId).toBe('lifi');
    expect(lifiJson.executionMode).toBe('permissionless_dex');
    expect(lifiJson.quote.toAmount).toBe('101.130129');
    expect(lifiJson.quote.metadata?.tool).toBe('fly');
    expect(seenUrls).toHaveLength(1);

    const lifiExec = await app.request('/v1/fx/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        quoteId: lifiJson.quote.quoteId,
        idempotencyKey: 'lifi_worker_exec_1',
      }),
    });
    expect(lifiExec.status).toBe(503);
    const lifiExecJson = (await lifiExec.json()) as {
      ok: boolean;
      code: string;
      providerId: string;
    };
    expect(lifiExecJson.ok).toBe(false);
    expect(lifiExecJson.providerId).toBe('lifi');
    expect(lifiExecJson.code).toBe('PROVIDER_UNAVAILABLE');

    const envAutoRes = await app.fetch(
      new Request('http://localhost/v1/fx/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fromAsset: 'USDC',
          toAsset: 'EURC',
          fromAmount: '100.00',
        }),
      }),
      {
        LIFI_ENABLED: 'true',
        LIFI_API_URL: 'https://li.quest/v1',
        LIFI_API_KEY: 'worker-lifi-secret',
      }
    );
    expect(envAutoRes.status).toBe(200);
    const envAutoJson = (await envAutoRes.json()) as { providerId: string };
    expect(envAutoJson.providerId).toBe('lifi');
    expect(seenApiKeys[1]).toBe('worker-lifi-secret');

    const envFallbackRes = await app.fetch(
      new Request('http://localhost/v1/fx/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fromAsset: 'USDC',
          toAsset: 'PHPC',
          fromAmount: '100.00',
        }),
      }),
      {
        LIFI_ENABLED: 'true',
        LIFI_API_URL: 'https://li.quest/v1',
      }
    );
    expect(envFallbackRes.status).toBe(200);
    const envFallbackJson = (await envFallbackRes.json()) as {
      providerId: string;
      attempts: Array<{ providerId: string; ok: boolean; code?: string }>;
    };
    expect(envFallbackJson.providerId).toBe('arc-dex');
    expect(envFallbackJson.attempts[0]).toMatchObject({
      providerId: 'lifi',
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
    });
  });

  test('quotes native Stellar DEX paths and exposes stellarNativePathEnabled on /health', async () => {
    const seenUrls: string[] = [];
    const secret = 'fx-stellar-path-hmac-secret-32-chars!!';
    const nowSec = 1_760_006_000;
    const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      seenUrls.push(url);
      if (url.includes('source_amount=999999')) {
        return new Response(JSON.stringify({ _embedded: { records: [] } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          _embedded: {
            records: [
              {
                destination_amount: '92.4500000',
                path: [{ asset_type: 'native' }],
              },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const app = createFxApp({
      hmacSecret: secret,
      chainId: 5042002,
      fetchImpl: mockFetch,
      now: () => new Date(nowSec * 1000),
    });

    const healthRes = await app.request('/health');
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as {
      ok: boolean;
      stellarNativePathEnabled: boolean;
    };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.stellarNativePathEnabled).toBe(true);

    const pathBody = JSON.stringify({
      sourceAsset: 'USDC',
      destinationAsset: 'EURC',
      sourceAmount: '100.00',
      network: 'stellar-mainnet',
    });
    const unsigned = await app.request('/v1/fx/stellar-path-quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: pathBody,
    });
    expect(unsigned.status).toBe(401);

    const pathSig = await signMotoraFxRequest({
      secret,
      method: 'POST',
      path: '/v1/fx/stellar-path-quote',
      body: pathBody,
      timestampSeconds: nowSec,
    });
    const mainnetRes = await app.request('/v1/fx/stellar-path-quote', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [MOTORA_FX_SIGNATURE_HEADER]: pathSig,
      },
      body: pathBody,
    });
    expect(mainnetRes.status).toBe(200);
    const mainnetJson = (await mainnetRes.json()) as {
      ok: boolean;
      routeKind: string;
      fallbackRecommended: boolean;
      quote: {
        ok: boolean;
        network: string;
        destinationAmount: string;
        pathAssets: string[];
        hopCount: number;
        settlementSeconds: number;
      };
    };
    expect(mainnetJson.ok).toBe(true);
    expect(mainnetJson.routeKind).toBe('stellar_native_path');
    expect(mainnetJson.fallbackRecommended).toBe(false);
    expect(mainnetJson.quote.ok).toBe(true);
    expect(mainnetJson.quote.network).toBe('stellar-mainnet');
    expect(mainnetJson.quote.destinationAmount).toBe('92.4500000');
    expect(mainnetJson.quote.pathAssets).toEqual(['XLM']);
    expect(mainnetJson.quote.hopCount).toBe(1);
    expect(mainnetJson.quote.settlementSeconds).toBe(5);
    expect(seenUrls[0]).toStartWith('https://horizon.stellar.org/paths/strict-send?');

    const emptyBody = JSON.stringify({
      sourceAsset: 'USDC',
      destinationAsset: 'EURC',
      sourceAmount: '999999',
    });
    const emptySig = await signMotoraFxRequest({
      secret,
      method: 'POST',
      path: '/v1/fx/stellar-path-quote',
      body: emptyBody,
      timestampSeconds: nowSec,
    });
    const emptyRes = await app.request('/v1/fx/stellar-path-quote', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [MOTORA_FX_SIGNATURE_HEADER]: emptySig,
      },
      body: emptyBody,
    });
    expect(emptyRes.status).toBe(200);
    const emptyJson = (await emptyRes.json()) as {
      ok: boolean;
      routeKind: string;
      fallbackRecommended: boolean;
      quote: { ok: boolean; network: string; reason?: string };
    };
    expect(emptyJson.ok).toBe(true);
    expect(emptyJson.routeKind).toBe('stellar_native_path');
    expect(emptyJson.fallbackRecommended).toBe(true);
    expect(emptyJson.quote.ok).toBe(false);
    expect(emptyJson.quote.network).toBe('stellar-testnet');
    expect(emptyJson.quote.reason).toBe('no_path_liquidity');
    expect(seenUrls[1]).toStartWith('https://horizon-testnet.stellar.org/paths/strict-send?');

    const invalidBody = JSON.stringify({
      sourceAsset: 'BTC',
      destinationAsset: 'USDC',
      sourceAmount: '10',
    });
    const invalidSig = await signMotoraFxRequest({
      secret,
      method: 'POST',
      path: '/v1/fx/stellar-path-quote',
      body: invalidBody,
      timestampSeconds: nowSec,
    });
    const invalidRes = await app.request('/v1/fx/stellar-path-quote', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [MOTORA_FX_SIGNATURE_HEADER]: invalidSig,
      },
      body: invalidBody,
    });
    expect(invalidRes.status).toBe(400);
  });

  test('probes native Stellar DEX on POST /v1/fx/quote only when preferStellarNative is true', async () => {
    const seenHorizonUrls: string[] = [];
    const dexFetch = createTestDexFetch();
    const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith(TEST_DEX_API_URL)) {
        return dexFetch(input, init);
      }
      seenHorizonUrls.push(url);
      if (url.includes('source_amount=500.00')) {
        return new Response(JSON.stringify({ _embedded: { records: [] } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('destination_assets=native')) {
        return new Response(
          JSON.stringify({
            _embedded: {
              records: [{ destination_amount: '412.5000000', path: [] }],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          _embedded: {
            records: [{ destination_amount: '92.1000000', path: [] }],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const app = createFxApp({
      chainId: 5042002,
      dexApiUrl: TEST_DEX_API_URL,
      fetchImpl: mockFetch,
    });

    const defaultRes = await app.request('/v1/fx/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fromAsset: 'USDC',
        toAsset: 'EURC',
        fromAmount: '100.00',
      }),
    });
    expect(defaultRes.status).toBe(200);
    const defaultJson = (await defaultRes.json()) as Record<string, unknown>;
    expect(defaultJson['ok']).toBe(true);
    expect(defaultJson['stellarNativePath']).toBeUndefined();
    expect(defaultJson['recommendedRoute']).toBeUndefined();
    expect(seenHorizonUrls).toHaveLength(0);

    const nativeHitRes = await app.request('/v1/fx/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fromAsset: 'USDC',
        toAsset: 'EURC',
        fromAmount: '100.00',
        preferStellarNative: true,
      }),
    });
    expect(nativeHitRes.status).toBe(200);
    const nativeHitJson = (await nativeHitRes.json()) as {
      ok: boolean;
      quote: { quoteId: string };
      recommendedRoute: string;
      stellarNativePath: { ok: boolean; destinationAmount: string; settlementSeconds: number };
    };
    expect(nativeHitJson.ok).toBe(true);
    expect(nativeHitJson.quote.quoteId).toStartWith('sfx_q_');
    expect(nativeHitJson.recommendedRoute).toBe('stellar_native_path');
    expect(nativeHitJson.stellarNativePath.ok).toBe(true);
    expect(nativeHitJson.stellarNativePath.destinationAmount).toBe('92.1000000');
    expect(nativeHitJson.stellarNativePath.settlementSeconds).toBe(5);
    expect(seenHorizonUrls).toHaveLength(1);

    const nativeMissRes = await app.request('/v1/fx/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fromAsset: 'USDC',
        toAsset: 'EURC',
        fromAmount: '500.00',
        preferStellarNative: true,
      }),
    });
    expect(nativeMissRes.status).toBe(200);
    const nativeMissJson = (await nativeMissRes.json()) as {
      ok: boolean;
      quote: { quoteId: string };
      recommendedRoute: string;
      stellarNativePath: { ok: boolean; reason?: string };
    };
    expect(nativeMissJson.ok).toBe(true);
    expect(nativeMissJson.quote.quoteId).toStartWith('sfx_q_');
    expect(nativeMissJson.recommendedRoute).toBe('arc_cctp_lifi');
    expect(nativeMissJson.stellarNativePath.ok).toBe(false);
    expect(nativeMissJson.stellarNativePath.reason).toBe('no_path_liquidity');

    const xlmRes = await app.request('/v1/fx/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fromAsset: 'USDC',
        toAsset: 'XLM',
        fromAmount: '100.00',
        preferStellarNative: true,
      }),
    });
    expect(xlmRes.status).toBe(200);
    const xlmJson = (await xlmRes.json()) as {
      ok: boolean;
      providerId: string;
      executionMode: string;
      recommendedRoute: string;
      stellarNativePath: { ok: boolean; destinationAmount: string };
    };
    expect(xlmJson.ok).toBe(true);
    expect(xlmJson.providerId).toBe('stellar-native-dex');
    expect(xlmJson.executionMode).toBe('stellar_native_path');
    expect(xlmJson.recommendedRoute).toBe('stellar_native_path');
    expect(xlmJson.stellarNativePath.ok).toBe(true);
    expect(xlmJson.stellarNativePath.destinationAmount).toBe('412.5000000');
  });

  test('routes through live LI.FI and falls through to live Horizon DEX without simulated RFQ providers', async () => {
    const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://li.quest/v1/quote')) {
        if (url.includes('fromAmount=250000000')) {
          return new Response(
            JSON.stringify({
              id: 'lifi-live-quote-250',
              tool: 'fly',
              action: {
                fromAmount: '250000000',
                fromChainId: 5042002,
                toChainId: 5042002,
              },
              estimate: {
                toAmount: '271250000',
                toAmountMin: '269893750',
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ message: 'No route available on LI.FI' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.startsWith('https://horizon-testnet.stellar.org/paths/strict-send')) {
        return new Response(
          JSON.stringify({
            _embedded: {
              records: [{ destination_amount: '108.4200000', path: [] }],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const app = createFxApp({
      chainId: 5042002,
      fetchImpl: mockFetch,
    });

    const liveEnv = {
      LIFI_ENABLED: 'true',
      LIFI_API_URL: 'https://li.quest/v1',
      CCTP_LIVE: 'true',
    };

    const healthRes = await app.fetch(new Request('http://localhost/health'), liveEnv);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as {
      ok: boolean;
      providers: string[];
    };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.providers).toEqual(['lifi', 'arc-dex', 'stablefx']);

    const lifiRes = await app.fetch(
      new Request('http://localhost/v1/fx/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fromAsset: 'EURC',
          toAsset: 'USDC',
          fromAmount: '250.00',
        }),
      }),
      liveEnv
    );
    expect(lifiRes.status).toBe(200);
    const lifiJson = (await lifiRes.json()) as {
      ok: boolean;
      providerId: string;
      quote: { quoteId: string };
    };
    expect(lifiJson.providerId).toBe('lifi');

    const execWithoutSigner = await app.fetch(
      new Request('http://localhost/v1/fx/execute', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          quoteId: lifiJson.quote.quoteId,
          idempotencyKey: 'lifi_no_signer_live_1',
        }),
      }),
      liveEnv
    );
    expect(execWithoutSigner.status).toBe(503);
    expect(await execWithoutSigner.json()).toMatchObject({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
    });

    const horizonFallbackRes = await app.fetch(
      new Request('http://localhost/v1/fx/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fromAsset: 'EURC',
          toAsset: 'USDC',
          fromAmount: '100.00',
        }),
      }),
      liveEnv
    );
    expect(horizonFallbackRes.status).toBe(200);
    const horizonJson = (await horizonFallbackRes.json()) as {
      ok: boolean;
      providerId: string;
      executionMode: string;
      rate?: string;
      recommendedRoute: string;
      stellarNativePath: { ok: boolean; destinationAmount: string };
      attempts: Array<{ providerId: string; ok: boolean; code?: string }>;
    };
    expect(horizonJson.ok).toBe(true);
    expect(horizonJson.providerId).toBe('stellar-native-dex');
    expect(horizonJson.executionMode).toBe('stellar_native_path');
    expect(horizonJson.rate).toBe('1.084200');
    expect(horizonJson.stellarNativePath.destinationAmount).toBe('108.4200000');
    expect(horizonJson.attempts.map((a) => a.providerId)).toEqual(['lifi', 'arc-dex', 'stablefx']);
    expect(horizonJson.attempts[2]).toMatchObject({
      providerId: 'stablefx',
      ok: false,
      code: 'KYB_REQUIRED',
    });

    const nonStellarNoLiquidity = await app.fetch(
      new Request('http://localhost/v1/fx/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fromAsset: 'USDC',
          toAsset: 'PHPC',
          fromAmount: '100.00',
        }),
      }),
      liveEnv
    );
    expect(nonStellarNoLiquidity.status).toBe(403);
    const nonStellarJson = (await nonStellarNoLiquidity.json()) as {
      ok: boolean;
      code: string;
      attempts: Array<{ providerId: string }>;
    };
    expect(nonStellarJson.ok).toBe(false);
    expect(nonStellarJson.attempts.map((a) => a.providerId)).not.toContain('simulated-rfq');

    const explicitSimRes = await app.fetch(
      new Request('http://localhost/v1/fx/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fromAsset: 'EURC',
          toAsset: 'USDC',
          fromAmount: '100.00',
          provider: 'simulated-rfq',
        }),
      }),
      liveEnv
    );
    expect(explicitSimRes.status).toBe(400);
  });
});
