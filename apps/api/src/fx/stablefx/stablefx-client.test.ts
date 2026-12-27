import { createTestBridgeAdapter } from '../../testing/fx-bridge';
import { describe, expect, test } from 'bun:test';
import { decimalToMinorUnits } from './providers';
import {
  ARC_MAINNET_FX_ESCROW,
  ARC_NATIVE_GAS_PRECOMPILE,
  ARC_PERMIT2_ADDRESS,
  ARC_TESTNET_FX_ESCROW,
  ARC_ZERO_ADDRESS,
  ConversionError,
  type ConversionRecord,
  createArcDexProvider,
  createCrossChainConversionOrchestrator,
  createFxProviderRouter,
  createInMemoryConversionStore,
  createLiFiFxProvider,
  createLiveCctpBridgeAdapter,
  createPersistentConversionStore,
  createStableFxClient,
  createStableFxProvider,
  type CrossChainBridgeAdapter,
  discoverFxRegistry,
  findSupportedFxPair,
  type FxConversionPersistenceBackend,
  type FxConversionPersistenceRecord,
  getCanonicalArcRegistry,
  type LiFiTransactionRequest,
  isStableFxAsset,
  signMotoraFxRequest,
  type StableFxFetch,
  STELLAR_CCTP_FORWARDER_BY_CHAIN,
  verifyMotoraFxSignature,
} from './index';

const SAMPLE_STELLAR_CONTRACT = 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ';
const SAMPLE_ARC_WALLET = '0x1111111111111111111111111111111111111111';

async function verifiedSwap(record: ConversionRecord, txHash: string, amount: string) {
  const assets = getCanonicalArcRegistry(record.chainId).assets;
  const counterparty = '0x' + '3'.repeat(40);
  const location = { network: record.arcNetwork, txHash, blockOrLedger: 42 };
  return {
    debit: {
      ...location,
      logIndex: 1,
      asset: record.fromAsset,
      amountMinor: decimalToMinorUnits(
        record.quote.fromAmount,
        assets[record.fromAsset]!.decimals
      )!.toString(),
      senderAddress: record.arcWalletAddress,
      recipientAddress: counterparty,
    },
    credit: {
      ...location,
      logIndex: 3,
      asset: record.toAsset,
      amountMinor: decimalToMinorUnits(amount, assets[record.toAsset]!.decimals)!.toString(),
      senderAddress: counterparty,
      recipientAddress: record.arcWalletAddress,
    },
  };
}

function createTestDexFetch(options?: {
  readonly now?: () => Date;
  readonly quoteTtlMs?: number;
  readonly executionSlippageBps?: number;
}): StableFxFetch {
  let seq = 0;
  const quotes = new Map<string, { toAmount: string; decimals: number }>();
  const nowFn = options?.now ?? (() => new Date());
  const ttlMs = options?.quoteTtlMs ?? 60_000;
  const slippageBps = options?.executionSlippageBps ?? 0;

  return async (input: RequestInfo | URL, init?: RequestInit) => {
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
      const prices: Record<string, number> = {
        USD: 1,
        EUR: 1.085,
        GBP: 1.27,
        BTC: 95000,
        MXN: 0.058,
        PHP: 0.0175,
      };
      const fromUsd = prices[fromEntry.currency] ?? 1;
      const toUsd = prices[toEntry.currency] ?? 1;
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
          expiresAt: new Date(nowFn().getTime() + ttlMs).toISOString(),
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
  };
}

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

  test('quotes and executes EURC to USDC StableFX over signed HTTP', async () => {
    const hmacSecret = 'stablefx-client-hmac-secret-32-chars!!';
    const capturedPaths: string[] = [];
    const client = createStableFxClient({
      baseUrl: 'https://fx.test',
      hmacSecret,
      defaultChainId: 5042002,
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        capturedPaths.push(url.pathname);
        const body = String(init?.body ?? '');
        const sig = new Headers(init?.headers).get('X-Bufi-Motora-Fx-Signature');
        expect(
          await verifyMotoraFxSignature({
            secret: hmacSecret,
            header: sig,
            method: 'POST',
            path: url.pathname,
            body,
          })
        ).toBe(true);
        if (url.pathname === '/v1/fx/quote') {
          return new Response(
            JSON.stringify({
              quoteId: 'sfx_q_live_1',
              chainId: 5042002,
              fromAsset: 'EURC',
              toAsset: 'USDC',
              fromAmount: '200.00',
              toAmount: '216.67',
              rate: '1.083350',
              feeAmount: '0.30',
              feeAsset: 'EURC',
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
              settlementNetwork: 'arc-testnet',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            tradeId: 'sfx_t_live_1',
            quoteId: 'sfx_q_live_1',
            status: 'settled',
            chainId: 5042002,
            settlementTxHash: `0x${'ab'.repeat(32)}`,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch,
    });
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
    expect(capturedPaths).toEqual(['/v1/fx/quote', '/v1/fx/execute']);
  });

  test('seeds canonical Arc Testnet (5042002) and Arc Mainnet (5042) registries accurately', () => {
    const testnet = getCanonicalArcRegistry(5042002);
    expect(testnet.fxEscrow).toBe(ARC_TESTNET_FX_ESCROW);
    expect(testnet.permit2).toBe(ARC_PERMIT2_ADDRESS);
    expect(testnet.assetList).toHaveLength(14);
    expect(testnet.pairs).toHaveLength(26);
    expect(testnet.assets['AUDF']).toMatchObject({
      address: '0xd2a530170D71a9Cfe1651Fb468E2B98F7Ed7456b',
      decimals: 6,
      currency: 'AUD',
    });
    expect(testnet.assets['JPYC']).toMatchObject({
      address: '0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29',
      decimals: 18,
      currency: 'JPY',
    });
    expect(findSupportedFxPair(testnet, 'USDC', 'AUDF')).not.toBeNull();
    expect(findSupportedFxPair(testnet, 'USDC', 'WARS')).toBeNull();
    expect(findSupportedFxPair(testnet, 'AUDF', 'ZARU')).toBeNull();

    const mainnet = getCanonicalArcRegistry(5042);
    expect(mainnet.fxEscrow).toBe(ARC_MAINNET_FX_ESCROW);
    expect(mainnet.permit2).toBe(ARC_PERMIT2_ADDRESS);
    expect(mainnet.assetList).toHaveLength(17);
    expect(mainnet.pairs).toHaveLength(32);
    expect(mainnet.assets['CIRBTC']).toMatchObject({
      address: '0x171A4217b86A807A64eB94757Db6849fb4bDbAA0',
      decimals: 8,
      currency: 'BTC',
    });
    expect(mainnet.assets['WARS']).toMatchObject({
      address: '0x0DC4F92879B7670e5f4e4e6e3c801D229129D90D',
      decimals: 18,
      currency: 'ARS',
    });
    expect(findSupportedFxPair(mainnet, 'USDC', 'WARS')).not.toBeNull();
    expect(isStableFxAsset('CIRBTC')).toBe(false);
    expect(isStableFxAsset('CADD')).toBe(true);
    expect(testnet.assets['PHPC']).toBeUndefined();
    expect(testnet.assets['QCAD']?.currency).toBe('CAD');
    expect(testnet.assets['CADD']).toBeUndefined();
    expect(mainnet.assets['CADD']).toMatchObject({
      currency: 'CAD',
      decimals: 18,
      address: '0x24Bf8ae7B8E073d766A3509C25b45a6Ad30e9046',
    });
    for (const [symbol, currency] of Object.entries({
      GBPA: 'GBP',
      AUDF: 'AUD',
      CHFAU: 'CHF',
      SEKAU: 'SEK',
      EURAU: 'EUR',
    })) {
      expect(mainnet.assets[symbol]).toMatchObject({ currency, decimals: 6 });
      expect(findSupportedFxPair(mainnet, 'USDC', symbol)).not.toBeNull();
    }
    expect(findSupportedFxPair(mainnet, 'USDC', 'PHPC')).toBeNull();
  });

  test('a pair feed can route only pinned assets and cannot replace contracts', async () => {
    const mockFetch: StableFxFetch = async () =>
      new Response(
        JSON.stringify({
          fxEscrow: ARC_NATIVE_GAS_PRECOMPILE,
          permit2: '0x2222222222222222222222222222222222222222',
          tokens: [
            {
              symbol: 'AUDF',
              address: '0x2222222222222222222222222222222222222222',
              decimals: 6,
              currency: 'AUD',
            },
            {
              symbol: 'QCAD',
              address: '0x23d7CFFd0876f3ABb6B074287ba2aeefBc83825d',
              decimals: 18,
              currency: 'CAD',
            },
            {
              symbol: 'SGDC',
              address: '0x2222222222222222222222222222222222222222',
              decimals: 6,
              currency: 'SGD',
            },
            {
              symbol: 'BADGAS',
              address: ARC_NATIVE_GAS_PRECOMPILE,
              decimals: 18,
              currency: 'USD',
            },
            {
              symbol: 'BADZERO',
              address: ARC_ZERO_ADDRESS,
              decimals: 6,
              currency: 'USD',
            },
            {
              symbol: 'WRONGNET',
              address: '0x3333333333333333333333333333333333333333',
              decimals: 6,
              currency: 'EUR',
              chainId: 5042,
            },
          ],
          pairs: [
            { fromAsset: 'USDC', toAsset: 'SGDC' },
            { fromAsset: 'EURC', toAsset: 'GBPA' },
            { fromAsset: 'USDC', toAsset: 'AUDF' },
            { fromAsset: 'USDC', toAsset: 'QCAD' },
            { fromAsset: 'USDC', toAsset: 'ZARU' },
            { fromAsset: 'USDC', toAsset: 'BADGAS' },
            { fromAsset: 'USDC', toAsset: 'USDC' },
            { fromAsset: 'USDC', toAsset: 'UNKNOWN99' },
            { fromAsset: 'USDC', toAsset: 'ZARU', supported: false },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );

    const registry = await discoverFxRegistry({
      chainId: 5042002,
      upstreamPairsUrl: 'https://pairs.arc.example/v1/pairs',
      fetchImpl: mockFetch,
    });

    expect(registry.source).toBe('discovered');
    expect(registry.upstreamStatus).toBe('merged');
    expect(registry.fxEscrow).toBe(ARC_TESTNET_FX_ESCROW);
    expect(registry.assets['SGDC']).toBeUndefined();
    expect(registry.permit2).toBe(ARC_PERMIT2_ADDRESS);
    expect(registry.assets['AUDF']).toEqual(getCanonicalArcRegistry(5042002).assets['AUDF']);
    expect(registry.pairs).toHaveLength(1);
    expect(registry.assets['BADGAS']).toBeUndefined();
    expect(registry.assets['BADZERO']).toBeUndefined();
    expect(registry.assets['WRONGNET']).toBeUndefined();

    expect(findSupportedFxPair(registry, 'USDC', 'SGDC')).toBeNull();
    expect(findSupportedFxPair(registry, 'EURC', 'GBPA')).not.toBeNull();
    expect(findSupportedFxPair(registry, 'USDC', 'BADGAS')).toBeNull();
    expect(findSupportedFxPair(registry, 'USDC', 'ZARU')).toBeNull();

    const rejectionCodes = registry.rejectedEntries.map((entry) => entry.code);
    expect(rejectionCodes).toContain('NATIVE_GAS_PRECOMPILE_REJECTED');
    expect(rejectionCodes).toContain('ZERO_ADDRESS_REJECTED');
    expect(rejectionCodes).toContain('CHAIN_MISMATCH');
    expect(rejectionCodes).toContain('SELF_PAIR_REJECTED');
    expect(rejectionCodes).toContain('UNKNOWN_ASSET_PAIR_REJECTED');
    expect(rejectionCodes).toContain('UNSUPPORTED_PAIR_REJECTED');
  });

  test('enforces StableFX default-deny bonded mode, Arc DEX availability + slippage, and provider fallback routing', async () => {
    const stableFxFetch: StableFxFetch = async () =>
      new Response(
        JSON.stringify({
          quoteId: 'sfx_q_inst_1',
          chainId: 5042002,
          fromAsset: 'EURC',
          toAsset: 'USDC',
          fromAmount: '100.00',
          toAmount: '108.34',
          rate: '1.083400',
          feeAmount: '0.15',
          feeAsset: 'EURC',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          settlementNetwork: 'arc-testnet',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );

    const stableFxDenied = createStableFxProvider({
      clientConfig: { baseUrl: 'https://fx.test', fetchImpl: stableFxFetch },
    });
    const kybRes = await stableFxDenied.quote({
      fromAsset: 'EURC',
      toAsset: 'USDC',
      fromAmount: '100.00',
    });
    expect(kybRes.ok).toBe(false);
    if (!kybRes.ok) {
      expect(kybRes.code).toBe('KYB_REQUIRED');
    }

    const stableFxKyb = createStableFxProvider({
      clientConfig: { baseUrl: 'https://fx.test', fetchImpl: stableFxFetch },
      institutionalKybApproved: true,
    });
    const retailDenied = await stableFxKyb.quote({
      fromAsset: 'EURC',
      toAsset: 'USDC',
      fromAmount: '100.00',
      walletMode: 'customer_owned',
    });
    expect(retailDenied.ok).toBe(false);
    if (!retailDenied.ok) {
      expect(retailDenied.code).toBe('BONDED_MODE_DENIED');
    }
    const institutionalAllowed = await stableFxKyb.quote({
      fromAsset: 'EURC',
      toAsset: 'USDC',
      fromAmount: '100.00',
      walletMode: 'institutional_principal',
      institutionalPrincipalAuthorized: true,
    });
    expect(institutionalAllowed.ok).toBe(true);

    const unconfiguredDex = createArcDexProvider();
    const dexMissing = await unconfiguredDex.quote({
      fromAsset: 'USDC',
      toAsset: 'EURC',
      fromAmount: '100.00',
    });
    expect(dexMissing.ok).toBe(false);
    if (!dexMissing.ok) {
      expect(dexMissing.providerUnavailable).toBe(true);
      expect(dexMissing.code).toBe('PROVIDER_UNAVAILABLE');
    }

    const slippingDexFetch: StableFxFetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/quote')) {
        return new Response(
          JSON.stringify({
            quoteId: 'dex_q_1',
            toAmount: '92.00',
            minAmountOut: '91.50',
            rate: '0.920000',
            feeAmount: '0.15',
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          tradeId: 'dex_t_1',
          status: 'settled',
          amountOut: '90.00',
          txHash: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const liveDex = createArcDexProvider({
      dexApiUrl: 'https://dex.arc.example',
      fetchImpl: slippingDexFetch,
    });
    const dexQuote = await liveDex.quote({
      fromAsset: 'USDC',
      toAsset: 'EURC',
      fromAmount: '100.00',
      maxSlippageBps: 50,
    });
    expect(dexQuote.ok).toBe(true);
    if (dexQuote.ok) {
      const dexSwap = await liveDex.execute({
        quoteId: dexQuote.quote.quoteId,
        idempotencyKey: 'dex_idem_1',
      });
      expect(dexSwap.ok).toBe(false);
      if (!dexSwap.ok) {
        expect(dexSwap.code).toBe('SLIPPAGE_EXCEEDED');
      }
    }

    const configuredDex = createArcDexProvider({
      dexApiUrl: 'https://dex.arc.test',
      fetchImpl: createTestDexFetch(),
    });
    const disabledLiFi = createLiFiFxProvider({ enabled: false });
    const router = createFxProviderRouter({
      providers: [disabledLiFi, stableFxDenied, configuredDex],
      defaultPreference: ['lifi', 'stablefx', 'arc-dex'],
    });

    const routed = await router.quote({
      fromAsset: 'USDC',
      toAsset: 'AUDF',
      fromAmount: '100.00',
      chainId: 5042002,
      maxSlippageBps: 100,
    });
    expect(routed.ok).toBe(true);
    if (routed.ok) {
      expect(routed.providerId).toBe('arc-dex');
      expect(routed.quote.executionMode).toBe('permissionless_dex');
      expect(Number.parseFloat(routed.quote.minReceiveAmount)).toBeLessThan(
        Number.parseFloat(routed.quote.toAmount)
      );
      expect(routed.attempts).toHaveLength(3);
    }

    const mainnetBtc = await router.quote({
      fromAsset: 'USDC',
      toAsset: 'CIRBTC',
      fromAmount: '100.00',
      chainId: 5042,
    });
    expect(mainnetBtc.ok).toBe(true);
    if (mainnetBtc.ok) {
      expect(Number.parseFloat(mainnetBtc.quote.toAmount)).toBeGreaterThan(0.001);
      expect(Number.parseFloat(mainnetBtc.quote.minReceiveAmount)).toBeGreaterThan(0.001);
    }

    const unsupported = await router.quote({
      fromAsset: 'AUDF',
      toAsset: 'ZARU',
      fromAmount: '100.00',
      chainId: 5042002,
    });
    expect(unsupported.ok).toBe(false);
    if (!unsupported.ok) {
      expect(unsupported.code).toBe('UNSUPPORTED_PAIR');
      expect(unsupported.attempts).toHaveLength(0);
    }
  });

  test('a provider cannot settle on a quote or a hash without a confirmed output', async () => {
    const quotes = createTestDexFetch();
    const provider = createArcDexProvider({
      dexApiUrl: 'https://dex.invalid',
      fetchImpl: async (url, init) =>
        String(url).endsWith('/quote')
          ? quotes(url, init)
          : Response.json({
              tradeId: 'pending',
              txHash: '0x' + 'ab'.repeat(32),
              amountOut: '101.00',
            }),
    });
    const quote = await provider.quote({
      fromAsset: 'USDC',
      toAsset: 'EURC',
      fromAmount: '100.00',
    });
    if (!quote.ok) throw new Error(quote.message);
    const result = await provider.execute({
      quoteId: quote.quote.quoteId,
      idempotencyKey: 'pending',
    });
    if (!result.ok) throw new Error(result.message);
    expect(result.trade.status).toBe('pending');
    expect(result.trade.receivedAmount).toBeUndefined();
    expect(getCanonicalArcRegistry(5042002).assets.EURC!).not.toHaveProperty('referenceUsdPrice');
  });

  test('orchestrates stellar_to_arc_fx and arc_fx_to_stellar end-to-end without synthetic Stellar assets', async () => {
    const router = createFxProviderRouter({
      providers: [
        createArcDexProvider({
          dexApiUrl: 'https://dex.arc.test',
          fetchImpl: createTestDexFetch(),
        }),
      ],
      defaultPreference: ['arc-dex'],
    });
    const orchestrator = createCrossChainConversionOrchestrator({
      fxRouter: router,
      verifyTrade: verifiedSwap,
      store: createInMemoryConversionStore(),
      bridgeAdapter: createTestBridgeAdapter(),
    });

    const created = await orchestrator.createConversion({
      direction: 'stellar_to_arc_fx',
      chainId: 5042002,
      fromAsset: 'USDC',
      toAsset: 'EURC',
      fromAmount: '250.00',
      idempotencyKey: 'conv_idem_s2a_1',
      stellarWalletAddress: SAMPLE_STELLAR_CONTRACT,
      arcWalletAddress: SAMPLE_ARC_WALLET,
    });
    expect(created.idempotentReplay).toBe(false);
    expect(created.conversion.status).toBe('quoted');
    expect(created.conversion.syntheticAssetIssued).toBe(false);

    const replay = await orchestrator.createConversion({
      direction: 'stellar_to_arc_fx',
      chainId: 5042002,
      fromAsset: 'USDC',
      toAsset: 'EURC',
      fromAmount: '250.00',
      idempotencyKey: 'conv_idem_s2a_1',
      stellarWalletAddress: SAMPLE_STELLAR_CONTRACT,
      arcWalletAddress: SAMPLE_ARC_WALLET,
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.conversion.conversionId).toBe(created.conversion.conversionId);

    const s1 = await orchestrator.authorizeConversion({
      conversionId: created.conversion.conversionId,
      authorizationRef: 'passkey_approval_1',
    });
    expect(s1.status).toBe('authorized');
    const s2 = await orchestrator.advanceConversion({
      conversionId: created.conversion.conversionId,
    });
    expect(s2.status).toBe('source_leg_submitted');
    const s3 = await orchestrator.advanceConversion({
      conversionId: created.conversion.conversionId,
    });
    expect(s3.status).toBe('bridge_attested');
    const s4 = await orchestrator.advanceConversion({
      conversionId: created.conversion.conversionId,
    });
    expect(s4.status).toBe('destination_minted');
    const s5 = await orchestrator.advanceConversion({
      conversionId: created.conversion.conversionId,
    });
    expect(s5.status).toBe('fx_settled');
    const s6 = await orchestrator.advanceConversion({
      conversionId: created.conversion.conversionId,
    });
    expect(s6.status).toBe('completed');
    expect(s6.syntheticAssetIssued).toBe(false);
    expect(s6.actualReceivedAmount).toBeTruthy();

    const idempotentDone = await orchestrator.advanceConversion({
      conversionId: created.conversion.conversionId,
    });
    expect(idempotentDone.status).toBe('completed');
    expect(idempotentDone.history).toHaveLength(s6.history.length);

    const reverse = await orchestrator.createConversion({
      direction: 'arc_fx_to_stellar',
      chainId: 5042,
      fromAsset: 'WARS',
      toAsset: 'USDC',
      fromAmount: '500000.00',
      idempotencyKey: 'conv_idem_a2s_1',
      stellarWalletAddress: SAMPLE_STELLAR_CONTRACT,
      arcWalletAddress: SAMPLE_ARC_WALLET,
      authorizationRef: 'passkey_approval_2',
    });
    expect(reverse.conversion.cctpForwarderAddress).toBe(STELLAR_CCTP_FORWARDER_BY_CHAIN[5042]);
    const reverseDone = await orchestrator.advanceConversion({
      conversionId: reverse.conversion.conversionId,
      runToCompletion: true,
    });
    expect(reverseDone.status).toBe('completed');
    expect(reverseDone.syntheticAssetIssued).toBe(false);
    expect(reverseDone.fxTradeId).toBeTruthy();
    expect(reverseDone.destinationMintTxHash).toMatch(/^[a-f0-9]{64}$/);

    await expect(
      orchestrator.createConversion({
        direction: 'arc_fx_to_stellar',
        chainId: 5042002,
        fromAsset: 'EURC',
        toAsset: 'GBPA',
        fromAmount: '100.00',
        idempotencyKey: 'conv_synth_forbid',
        stellarWalletAddress: SAMPLE_STELLAR_CONTRACT,
        arcWalletAddress: SAMPLE_ARC_WALLET,
      })
    ).rejects.toThrow('CONVERSION_SYNTHETIC_ASSET_FORBIDDEN');
  });

  test('enforces quote expiry, slippage protection, and retry_fx / unwind_to_source recovery', async () => {
    let nowMs = 1_760_100_000_000;
    const now = () => new Date(nowMs);

    const expiryRouter = createFxProviderRouter({
      providers: [
        createArcDexProvider({
          dexApiUrl: 'https://dex.arc.test',
          fetchImpl: createTestDexFetch({ now, quoteTtlMs: 30_000 }),
          now,
        }),
      ],
      defaultPreference: ['arc-dex'],
      now,
    });
    const expiryOrchestrator = createCrossChainConversionOrchestrator({
      fxRouter: expiryRouter,
      verifyTrade: verifiedSwap,
      bridgeAdapter: createTestBridgeAdapter(),
      now,
    });

    const expConv = await expiryOrchestrator.createConversion({
      direction: 'stellar_to_arc_fx',
      chainId: 5042002,
      fromAsset: 'USDC',
      toAsset: 'EURC',
      fromAmount: '100.00',
      idempotencyKey: 'conv_expiry_1',
      stellarWalletAddress: SAMPLE_STELLAR_CONTRACT,
      arcWalletAddress: SAMPLE_ARC_WALLET,
    });
    nowMs += 45_000;
    await expect(
      expiryOrchestrator.authorizeConversion({
        conversionId: expConv.conversion.conversionId,
        authorizationRef: 'late_passkey',
      })
    ).rejects.toThrow('CONVERSION_QUOTE_EXPIRED');

    const slippingRouter = createFxProviderRouter({
      providers: [
        createArcDexProvider({
          dexApiUrl: 'https://dex.arc.test',
          fetchImpl: createTestDexFetch({ now, executionSlippageBps: 200 }),
          now,
        }),
      ],
      defaultPreference: ['arc-dex'],
      now,
    });
    const slipOrchestrator = createCrossChainConversionOrchestrator({
      fxRouter: slippingRouter,
      bridgeAdapter: createTestBridgeAdapter(),
      now,
    });

    const slipA = await slipOrchestrator.createConversion({
      direction: 'stellar_to_arc_fx',
      chainId: 5042002,
      fromAsset: 'USDC',
      toAsset: 'GBPA',
      fromAmount: '150.00',
      maxSlippageBps: 50,
      idempotencyKey: 'conv_slip_retry',
      stellarWalletAddress: SAMPLE_STELLAR_CONTRACT,
      arcWalletAddress: SAMPLE_ARC_WALLET,
      authorizationRef: 'passkey_slip_1',
    });

    let caughtError: unknown;
    try {
      await slipOrchestrator.advanceConversion({
        conversionId: slipA.conversion.conversionId,
        runToCompletion: true,
      });
    } catch (err) {
      caughtError = err;
    }
    expect(caughtError).toBeInstanceOf(ConversionError);
    expect((caughtError as ConversionError).code).toBe('CONVERSION_SLIPPAGE_EXCEEDED');

    const stranded = await slipOrchestrator.getConversion(slipA.conversion.conversionId);
    expect(stranded?.status).toBe('requires_review');
    await expect(
      slipOrchestrator.recoverConversion({
        conversionId: slipA.conversion.conversionId,
        action: 'retry_fx',
        maxSlippageBps: 300,
      })
    ).rejects.toThrow('CONVERSION_NOT_RECOVERABLE');

    const beforeSwap = async (key: string) => {
      const {
        conversion: { conversionId },
      } = await expiryOrchestrator.createConversion({
        direction: 'stellar_to_arc_fx',
        fromAsset: 'USDC',
        toAsset: 'MXNB',
        fromAmount: '80.00',
        maxSlippageBps: 25,
        idempotencyKey: key,
        stellarWalletAddress: SAMPLE_STELLAR_CONTRACT,
        arcWalletAddress: SAMPLE_ARC_WALLET,
        authorizationRef: 'passkey_' + key,
      });
      const burn = await expiryOrchestrator.advanceConversion({ conversionId });
      expect(burn.status).toBe('source_leg_submitted');
      nowMs += 45_000;
      await expect(
        expiryOrchestrator.advanceConversion({ conversionId, runToCompletion: true })
      ).rejects.toThrow('CONVERSION_QUOTE_EXPIRED');
      expect(
        (await expiryOrchestrator.getConversion(conversionId))?.failure?.strandedLocation
      ).toBe('arc_usdc');
      return conversionId;
    };
    const retryId = await beforeSwap('retry');
    await expect(
      expiryOrchestrator.recoverConversion({
        conversionId: retryId,
        action: 'retry_fx',
        maxSlippageBps: 300,
      })
    ).rejects.toThrow('CONVERSION_NOT_RECOVERABLE');
    const recovered = await expiryOrchestrator.recoverConversion({
      conversionId: retryId,
      action: 'retry_fx',
    });
    expect(recovered.status).toBe('completed');
    expect(recovered.recoveryAttempts).toBe(1);
    const unwindId = await beforeSwap('unwind');
    const unwind = () =>
      expiryOrchestrator.recoverConversion({ conversionId: unwindId, action: 'unwind_to_source' });
    const unwound = await unwind();
    expect(unwound.status).toBe('unwound_to_source');
    expect(unwound.unwindTxHash).toMatch(/^[a-f0-9]{64}$/);
    expect((await unwind()).unwindTxHash).toBe(unwound.unwindTxHash);

    let burnCount = 0;
    let attestationAttempts = 0;
    const baseTestBridge = createTestBridgeAdapter();
    const flakyBridge: CrossChainBridgeAdapter = {
      ...baseTestBridge,
      async submitBurn(input) {
        burnCount += 1;
        return baseTestBridge.submitBurn(input);
      },
      async fetchAttestation(input) {
        attestationAttempts += 1;
        if (attestationAttempts === 1) {
          throw new Error('Iris attestation temporarily unavailable');
        }
        return baseTestBridge.fetchAttestation(input);
      },
    };
    const bridgeOrchestrator = createCrossChainConversionOrchestrator({
      fxRouter: createFxProviderRouter({
        providers: [
          createArcDexProvider({
            dexApiUrl: 'https://dex.arc.test',
            fetchImpl: createTestDexFetch({ now }),
            now,
          }),
        ],
        defaultPreference: ['arc-dex'],
        now,
      }),
      bridgeAdapter: flakyBridge,
      verifyTrade: verifiedSwap,
      now,
    });
    const flaky = await bridgeOrchestrator.createConversion({
      direction: 'stellar_to_arc_fx',
      chainId: 5042002,
      fromAsset: 'USDC',
      toAsset: 'EURC',
      fromAmount: '50.00',
      idempotencyKey: 'conv_bridge_retry',
      stellarWalletAddress: SAMPLE_STELLAR_CONTRACT,
      arcWalletAddress: SAMPLE_ARC_WALLET,
      authorizationRef: 'passkey_bridge_1',
    });
    await expect(
      bridgeOrchestrator.advanceConversion({
        conversionId: flaky.conversion.conversionId,
        runToCompletion: true,
      })
    ).rejects.toThrow('CONVERSION_BRIDGE_FAILED');
    const resumed = await bridgeOrchestrator.recoverConversion({
      conversionId: flaky.conversion.conversionId,
      action: 'retry_fx',
    });
    expect(resumed.status).toBe('completed');
    expect(burnCount).toBe(1);
  });

  test('persists conversions across orchestrator restarts via createPersistentConversionStore', async () => {
    const rowsById = new Map<string, FxConversionPersistenceRecord>();
    const idByIdempotency = new Map<string, string>();
    const backend: FxConversionPersistenceBackend = {
      async saveFxConversion(input) {
        const nowIso = new Date().toISOString();
        const existing = rowsById.get(input.conversionId);
        const saved: FxConversionPersistenceRecord = {
          conversionId: input.conversionId,
          idempotencyKey: input.idempotencyKey,
          payload: input.payload,
          createdAt: input.createdAt ?? existing?.createdAt ?? nowIso,
          updatedAt: input.updatedAt ?? nowIso,
        };
        rowsById.set(saved.conversionId, saved);
        idByIdempotency.set(saved.idempotencyKey, saved.conversionId);
        return saved;
      },
      async getFxConversion(conversionId) {
        return rowsById.get(conversionId) ?? null;
      },
      async getFxConversionByIdempotencyKey(idempotencyKey) {
        const id = idByIdempotency.get(idempotencyKey);
        return id ? (rowsById.get(id) ?? null) : null;
      },
      async listFxConversionsByTxHash(hash) {
        return [...rowsById.values()].filter(({ payload }) => payload.sourceTxHash === hash);
      },
      async listFxConversions(limit) {
        const list = Array.from(rowsById.values());
        return limit !== undefined ? list.slice(0, limit) : list;
      },
    };

    const router = createFxProviderRouter({
      providers: [
        createArcDexProvider({
          dexApiUrl: 'https://dex.arc.test',
          fetchImpl: createTestDexFetch(),
        }),
      ],
      defaultPreference: ['arc-dex'],
    });
    const orchestratorA = createCrossChainConversionOrchestrator({
      fxRouter: router,
      store: createPersistentConversionStore(backend),
      bridgeAdapter: createTestBridgeAdapter(),
    });

    const created = await orchestratorA.createConversion({
      direction: 'stellar_to_arc_fx',
      chainId: 5042002,
      fromAsset: 'USDC',
      toAsset: 'EURC',
      fromAmount: '100.00',
      idempotencyKey: 'persist_conv_1',
      stellarWalletAddress: SAMPLE_STELLAR_CONTRACT,
      arcWalletAddress: SAMPLE_ARC_WALLET,
      authorizationRef: 'passkey_persist_1',
    });
    const afterBurn = await orchestratorA.advanceConversion({
      conversionId: created.conversion.conversionId,
    });
    expect(afterBurn.status).toBe('source_leg_submitted');

    const orchestratorB = createCrossChainConversionOrchestrator({
      fxRouter: router,
      verifyTrade: verifiedSwap,
      store: createPersistentConversionStore(backend),
      bridgeAdapter: createTestBridgeAdapter(),
    });
    const replay = await orchestratorB.createConversion({
      direction: 'stellar_to_arc_fx',
      chainId: 5042002,
      fromAsset: 'USDC',
      toAsset: 'EURC',
      fromAmount: '100.00',
      idempotencyKey: 'persist_conv_1',
      stellarWalletAddress: SAMPLE_STELLAR_CONTRACT,
      arcWalletAddress: SAMPLE_ARC_WALLET,
      authorizationRef: 'passkey_persist_1',
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.conversion.status).toBe('source_leg_submitted');

    const completed = await orchestratorB.advanceConversion({
      conversionId: created.conversion.conversionId,
      runToCompletion: true,
    });
    expect(completed.status).toBe('completed');
    const listed = await orchestratorB.listConversions();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.status).toBe('completed');
  });

  test('a burn reference cannot start a swap until its transfer, attestation and destination mint are confirmed', async () => {
    const router = createFxProviderRouter({
      providers: [
        createArcDexProvider({
          dexApiUrl: 'https://dex.arc.test',
          fetchImpl: createTestDexFetch(),
        }),
      ],
      defaultPreference: ['arc-dex'],
    });
    const burn = 'a'.repeat(64);
    const mint = '0x' + 'b'.repeat(64);
    let reads = 0;
    let mints = 0;
    const bridge = createLiveCctpBridgeAdapter({
      irisApiBaseUrl: 'https://iris.invalid',
      fetchImpl: async () => {
        reads++;
        return Response.json({ messages: [{ status: 'pending_confirmations' }] });
      },
    });
    const orchestrator = createCrossChainConversionOrchestrator({
      fxRouter: router,
      bridgeAdapter: {
        ...bridge,
        canMint: () => true,
        async submitBurn() {
          return { txHash: burn, status: 'confirmed' };
        },
        async fetchAttestation(input) {
          if (!reads) return bridge.fetchAttestation(input);
          reads++;
          return { attestationHash: '0xabcd', cctpNonce: 'nonce' };
        },
        async mintDestination() {
          mints++;
          return { txHash: mint, status: 'confirmed' };
        },
      },
    });
    const {
      conversion: { conversionId },
    } = await orchestrator.createConversion({
      direction: 'stellar_to_arc_fx',
      fromAsset: 'USDC',
      toAsset: 'EURC',
      fromAmount: '75.00',
      idempotencyKey: 'live-burn',
      stellarWalletAddress: SAMPLE_STELLAR_CONTRACT,
      arcWalletAddress: SAMPLE_ARC_WALLET,
      authorizationRef: 'session',
      sourceBurnTxHash: burn,
    });
    const submitted = await orchestrator.advanceConversion({ conversionId, runToCompletion: true });
    expect(submitted.status).toBe('source_leg_submitted');
    expect(reads).toBe(0);
    const source = {
      kind: 'transfer' as const,
      conversionId,
      network: 'stellar-testnet' as const,
      txHash: burn,
      logIndex: 1,
      blockOrLedger: 10,
      asset: 'USDC',
      amountMinor: '750000000',
      senderAddress: SAMPLE_STELLAR_CONTRACT,
      recipientAddress: null,
    };
    const pending = await orchestrator.applyEvent(source);
    expect(pending.status).toBe('attestation_pending');
    expect(pending.destinationMintTxHash).toBeUndefined();
    expect(reads).toBe(1);
    await orchestrator.advanceConversion({ conversionId, runToCompletion: true });
    await orchestrator.applyEvent(source);
    expect(reads).toBe(1);
    const ready = {
      kind: 'attestation_ready' as const,
      conversionId,
      network: source.network,
      txHash: burn,
      eventId: 'ready-1',
    };
    const minted = await orchestrator.applyEvent(ready);
    expect(minted.status).toBe('mint_submitted');
    expect(minted.actualReceivedAmount).toBeUndefined();
    expect(minted.destinationMintTxHash).toBe(mint);
    await orchestrator.applyEvent(ready);
    expect(reads).toBe(2);
    expect(mints).toBe(1);
    const receipt = {
      ...source,
      network: 'arc-testnet' as const,
      txHash: mint,
      logIndex: 4,
      blockOrLedger: 25,
      amountMinor: '75000000',
      senderAddress: null,
      recipientAddress: SAMPLE_ARC_WALLET,
    };
    await expect(orchestrator.applyEvent({ ...receipt, amountMinor: '74000000' })).rejects.toThrow(
      'CONVERSION_EVENT_MISMATCH'
    );
    expect((await orchestrator.getConversion(conversionId))?.status).toBe('mint_submitted');
    const swap = await orchestrator.applyEvent(receipt);
    expect(swap.status).toBe('fx_submitted');
    expect(swap.actualReceivedAmount).toBeUndefined();
    const debit = await orchestrator.applyEvent({
      ...receipt,
      logIndex: 6,
      blockOrLedger: 26,
      txHash: swap.fxTxHash!,
      senderAddress: SAMPLE_ARC_WALLET,
      recipientAddress: '0x' + '2'.repeat(40),
    });
    expect(debit.status).toBe('fx_submitted');
    const done = await orchestrator.applyEvent({
      ...receipt,
      logIndex: 7,
      blockOrLedger: 26,
      asset: swap.toAsset,
      txHash: swap.fxTxHash!,
      senderAddress: '0x' + '2'.repeat(40),
      amountMinor: decimalToMinorUnits(swap.reportedReceivedAmount!, 6)!.toString(),
    });
    expect(done.status).toBe('completed');
    expect(done.actualReceivedAmount).toBeTruthy();
    expect((await orchestrator.applyEvent(receipt)).revision).toBe(done.revision);
    const removed = await orchestrator.applyEvent({
      kind: 'removed',
      conversionId,
      network: receipt.network,
      txHash: mint,
    });
    expect(removed.status).toBe('reversed');
    expect((await orchestrator.applyEvent(receipt)).status).toBe('reversed');
  });

  test('createLiFiFxProvider parses Arc Testnet quote JSON, sends API key, enforces slippage/expiry, and falls back on 404', async () => {
    let nowMs = 1_760_200_000_000;
    const now = () => new Date(nowMs);
    const seenRequests: Array<{ readonly url: string; readonly apiKey: string | null }> = [];
    let quoteBehavior: 'ok' | 'excess_slippage' | 'no_route' = 'ok';

    const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      seenRequests.push({
        url,
        apiKey: new Headers(init?.headers).get('x-lifi-api-key'),
      });
      if (quoteBehavior === 'no_route') {
        return new Response(
          JSON.stringify({ message: 'No available quotes for the requested transfer' }),
          { status: 404, headers: { 'content-type': 'application/json' } }
        );
      }
      const toAmountMin = quoteBehavior === 'excess_slippage' ? '95000000' : '100624478';
      return new Response(
        JSON.stringify({
          type: 'lifi',
          id: '01a2aa69-a150-7307-8485-ebe429e52f35:0',
          tool: 'fly',
          action: {
            fromAmount: '100000000',
            fromChainId: 5042002,
            toChainId: 5042002,
            slippage: 0.005,
          },
          estimate: {
            tool: 'fly',
            approvalAddress: '0xFf70F4A1d11995621854F3692acF286d8aCd04b2',
            toAmount: '101130129',
            toAmountMin,
            feeCosts: [
              {
                name: 'LIFI Fixed Fee',
                amount: '250000',
                amountUSD: '0.2499',
                token: {
                  address: '0x3600000000000000000000000000000000000000',
                  symbol: 'USDC',
                  decimals: 6,
                },
              },
            ],
          },
          transactionRequest: {
            to: '0xFf70F4A1d11995621854F3692acF286d8aCd04b2',
            from: SAMPLE_ARC_WALLET,
            data: '0x5fd9ae2e',
            value: '0x0',
            chainId: 5042002,
            gasLimit: '0x8f3e5',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const submittedTxs: LiFiTransactionRequest[] = [];
    const signedProvider = createLiFiFxProvider({
      apiKey: 'lifi_live_key_123',
      fetchImpl: mockFetch,
      now,
      quoteTtlMs: 30_000,
      async submitTransaction(txRequest) {
        submittedTxs.push(txRequest);
        return {
          txHash: `0x${'ab'.repeat(32)}`,
          status: 'settled',
        };
      },
    });

    const preview = { fromAsset: 'USDC', toAsset: 'EURC', fromAmount: '100.00' } as const;
    expect(await signedProvider.quote(preview)).toMatchObject({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
    });
    expect(
      await signedProvider.quote({
        ...preview,
        walletMode: 'institutional_principal',
        fromAddress: SAMPLE_ARC_WALLET,
      })
    ).toMatchObject({ ok: false });
    expect(seenRequests).toHaveLength(0);
    const quoteOutcome = await signedProvider.quote({
      fromAddress: SAMPLE_ARC_WALLET,
      fromAsset: 'USDC',
      toAsset: 'EURC',
      fromAmount: '100.00',
      chainId: 5042002,
      maxSlippageBps: 50,
    });
    expect(quoteOutcome.ok).toBe(true);
    if (!quoteOutcome.ok) {
      throw new Error('Expected LI.FI quote to succeed');
    }
    expect(quoteOutcome.quote.providerId).toBe('lifi');
    expect(quoteOutcome.quote.executionMode).toBe('permissionless_dex');
    expect(quoteOutcome.quote.fromAmount).toBe('100.00');
    expect(quoteOutcome.quote.toAmount).toBe('101.130129');
    expect(quoteOutcome.quote.minReceiveAmount).toBe('100.624478');
    expect(quoteOutcome.quote.executionFeeAmount).toBe('0.25');
    expect(quoteOutcome.quote.rate).toBe('1.011301');
    expect(quoteOutcome.quote.metadata).toEqual({
      tool: 'fly',
      transactionRequestPresent: true,
      approvalAddress: '0xFf70F4A1d11995621854F3692acF286d8aCd04b2',
    });

    expect(seenRequests).toHaveLength(1);
    const parsedUrl = new URL(seenRequests[0]!.url);
    expect(`${parsedUrl.origin}${parsedUrl.pathname}`).toBe('https://li.quest/v1/quote');
    expect(parsedUrl.searchParams.get('fromChain')).toBe('5042002');
    expect(parsedUrl.searchParams.get('toChain')).toBe('5042002');
    expect(parsedUrl.searchParams.get('fromToken')).toBe(
      '0x3600000000000000000000000000000000000000'
    );
    expect(parsedUrl.searchParams.get('toToken')).toBe(
      '0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a'
    );
    expect(parsedUrl.searchParams.get('fromAmount')).toBe('100000000');
    expect(parsedUrl.searchParams.get('fromAddress')).toBe(SAMPLE_ARC_WALLET);
    expect(parsedUrl.searchParams.get('slippage')).toBe('0.005');
    expect(parsedUrl.searchParams.get('integrator')).toBe('pasillo-stellar-arc');
    expect(seenRequests[0]?.apiKey).toBe('lifi_live_key_123');

    const liveExec = await signedProvider.execute({
      quoteId: quoteOutcome.quote.quoteId,
      idempotencyKey: 'lifi_live_exec_1',
    });
    expect(liveExec.ok).toBe(true);
    if (liveExec.ok) {
      expect(liveExec.trade.executionMode).toBe('permissionless_dex');
      expect(liveExec.trade.status).toBe('pending');
      expect(liveExec.trade.receivedAmount).toBeUndefined();
      expect(liveExec.trade.settlementTxHash).toBe(`0x${'ab'.repeat(32)}`);
    }
    expect(submittedTxs).toHaveLength(1);
    expect(submittedTxs[0]?.to).toBe('0xFf70F4A1d11995621854F3692acF286d8aCd04b2');

    nowMs += 31_000;
    const expiredExec = await signedProvider.execute({
      quoteId: quoteOutcome.quote.quoteId,
      idempotencyKey: 'lifi_live_exec_expired',
    });
    expect(expiredExec.ok).toBe(false);
    if (!expiredExec.ok) {
      expect(expiredExec.code).toBe('QUOTE_EXPIRED');
    }

    const unsignedProvider = createLiFiFxProvider({
      fetchImpl: mockFetch,
      now,
      quoteTtlMs: 30_000,
    });
    const unsignedQuote = await unsignedProvider.quote({
      fromAddress: SAMPLE_ARC_WALLET,
      fromAsset: 'USDC',
      toAsset: 'EURC',
      fromAmount: '100.00',
      chainId: 5042002,
      maxSlippageBps: 50,
    });
    expect(unsignedQuote.ok).toBe(true);
    if (unsignedQuote.ok) {
      const slippageBlocked = await unsignedProvider.execute({
        quoteId: unsignedQuote.quote.quoteId,
        idempotencyKey: 'lifi_unsigned_slip_fail',
        minReceiveAmount: '105.00',
      });
      expect(slippageBlocked.ok).toBe(false);
      if (!slippageBlocked.ok) {
        expect(slippageBlocked.code).toBe('SLIPPAGE_EXCEEDED');
      }

      const unsignedExec = await unsignedProvider.execute({
        quoteId: unsignedQuote.quote.quoteId,
        idempotencyKey: 'lifi_unsigned_exec_1',
      });
      expect(unsignedExec.ok).toBe(false);
      if (!unsignedExec.ok) {
        expect(unsignedExec.providerId).toBe('lifi');
        expect(unsignedExec.code).toBe('PROVIDER_UNAVAILABLE');
        expect(unsignedExec.providerUnavailable).toBe(true);
      }
    }

    quoteBehavior = 'excess_slippage';
    const quoteSlippage = await unsignedProvider.quote({
      fromAddress: SAMPLE_ARC_WALLET,
      fromAsset: 'USDC',
      toAsset: 'EURC',
      fromAmount: '100.00',
      chainId: 5042002,
      maxSlippageBps: 50,
    });
    expect(quoteSlippage.ok).toBe(false);
    if (!quoteSlippage.ok) {
      expect(quoteSlippage.code).toBe('SLIPPAGE_EXCEEDED');
    }

    quoteBehavior = 'no_route';
    const router = createFxProviderRouter({
      providers: [
        unsignedProvider,
        createArcDexProvider({
          dexApiUrl: 'https://dex.arc.test',
          fetchImpl: createTestDexFetch({ now }),
          now,
        }),
      ],
      defaultPreference: ['lifi', 'arc-dex'],
      now,
    });
    const fallbackRouted = await router.quote({
      fromAddress: SAMPLE_ARC_WALLET,
      fromAsset: 'USDC',
      toAsset: 'AUDF',
      fromAmount: '100.00',
      chainId: 5042002,
    });
    expect(fallbackRouted.ok).toBe(true);
    if (fallbackRouted.ok) {
      expect(fallbackRouted.providerId).toBe('arc-dex');
      expect(fallbackRouted.attempts).toHaveLength(2);
      expect(fallbackRouted.attempts[0]).toMatchObject({
        providerId: 'lifi',
        ok: false,
        code: 'PROVIDER_UNAVAILABLE',
        providerUnavailable: true,
      });
    }
  });
});

test('the signed institutional adapter never sends custom requests to public Circle APIs or an insecure URL', async () => {
  let calls = 0;
  for (const baseUrl of [
    'https://api-sandbox.circle.com',
    'https://api.circle.com',
    'http://broker.example/',
    'https://u:pass@broker.example/',
    'https://broker.example/fx?override',
  ]) {
    const client = createStableFxClient({
      baseUrl,
      hmacSecret: 'test',
      apiKey: 'secret',
      fetchImpl: async () => {
        calls++;
        return Response.json({});
      },
    });
    await expect(
      client.quote({ fromAsset: 'USDC', toAsset: 'EURC', fromAmount: '100' })
    ).rejects.toThrow();
  }
  expect(calls).toBe(0);
});
