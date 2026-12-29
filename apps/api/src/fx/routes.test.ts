import { createTestBridgeAdapter } from '../testing/fx-bridge';
import { testEurSwap } from '../testing/swap-quote';
import {
  processGoldskyCashflowWebhookBatch,
  processStellarSacCashflowWebhookBatch,
} from '../cashflow';
import { swapNonce } from './quote';
import { describe, expect, test } from 'bun:test';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import { createMemoryHarnessStore, ensureD1Schema, type HarnessStore } from '@stellar-whatsapp/db';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import { contractStrkeyToBytes32 } from '@stellar-whatsapp/wallet-core';
import { ERC20_TRANSFER_EVENT_TOPIC, EVM_PINNED_CONTRACTS } from '@stellar-whatsapp/wallet-evm';
import { getStellarNetworkContracts } from '@stellar-whatsapp/wallet-stellar';
import { Hono } from 'hono';
import { createFxApp, type FxWorkerEnv, getFxHealthPayload, mountFxRoutes } from './routes';
import {
  ARC_MAINNET_FX_ESCROW,
  ARC_NATIVE_GAS_PRECOMPILE,
  ARC_TESTNET_FX_ESCROW,
  getCanonicalArcRegistry,
  MOTORA_FX_SIGNATURE_HEADER,
  signMotoraFxRequest,
  type StableFxFetch,
} from './stablefx';

const SAMPLE_STELLAR_WALLET = 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ';
const SAMPLE_ARC_WALLET = '0x1111111111111111111111111111111111111111';
const TEST_DEX_API_URL = 'https://dex.arc.test';

function createTestDexFetch(options?: {
  readonly now?: () => Date;
  readonly executionSlippageBps?: number;
}): StableFxFetch {
  let seq = 0;
  const quotes = new Map<string, { toAmount: string; decimals: number }>();
  const nowFn = options?.now ?? (() => new Date());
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
  };
}

const FX_HMAC = 'signed-worker-route-test-minimum-32-char';
const sourceBurnTxHash = 'a'.repeat(64);
const mintTxHash = '0x' + 'b'.repeat(64);
const tradeTxHash = '0x' + 'c'.repeat(64);
const intentId = 'approval_fx_001';
const conversionsPath = '/v1/fx/conversions';
const eventsPath = '/v1/webhooks/fx-events';
const conversionMetadata = {
  fromAsset: 'USDC',
  toAsset: 'EURC',
  fromAmount: '200.00',
  arcWalletAddress: SAMPLE_ARC_WALLET,
  chainId: 5042002,
};
const signedConversion = {
  ...conversionMetadata,
  direction: 'stellar_to_arc_fx',
  idempotencyKey: 'conv_' + intentId,
  authorizationRef: intentId,
  stellarWalletAddress: SAMPLE_STELLAR_WALLET,
  sourceBurnTxHash,
};

async function seedApproval(store: HarnessStore, status: 'confirmed' | 'submitted' = 'confirmed') {
  const terms = testEurSwap(SAMPLE_ARC_WALLET, 200);
  const customer = { workspaceId: 'ws_fx', customerId: 'customer_fx' };
  await store.upsertCustomerWallet({
    ...customer,
    whatsappUserId: null,
    displayName: null,
    stellarNetwork: 'stellar-testnet',
    arcNetwork: 'arc-testnet',
    stellarAddress: SAMPLE_STELLAR_WALLET,
    stellarDeployed: true,
    arcAddress: SAMPLE_ARC_WALLET,
    arcDeployed: true,
    passkeyCredentialId: 'cred',
    passkeyPublicKeySpki: 'spki',
    passkeyRpId: 'example.org',
    passkeyCounter: 1,
    holdings: [],
  });
  await store.saveWalletApprovalSession({
    ...customer,
    intentId,
    approvalId: null,
    sessionKind: 'cctp_convert',
    tokenHash: 'used',
    channelThreadId: null,
    recipientDisplayName: 'Test',
    bankDisplayName: 'Test',
    destinationCity: 'Test',
    prepared: {
      intent: {
        intentId,
        customerId: customer.customerId,
        nonce: await swapNonce(intentId, terms),
        actionKind: 'cross_chain_cctp_rebalance',
        network: 'stellar-testnet',
        walletAddress: SAMPLE_STELLAR_WALLET,
        asset: 'USDC',
        assetDecimals: 7,
        amountMinor: '2000000000',
      },
      intentHash: 'intent-digest',
      conversionMetadata: terms,
    },
    simulation: {},
    steps: [],
    executionResult: {
      status: 'awaiting_conversion',
      submission: {
        intentId,
        intentHash: 'intent-digest',
        network: 'stellar-testnet',
        status,
        txHash: sourceBurnTxHash,
      },
    },
    consumedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
}

async function signedRequest(path: string, payload?: unknown, secret = FX_HMAC) {
  const method = payload === undefined ? 'GET' : 'POST';
  const body = payload === undefined ? '' : JSON.stringify(payload);
  const signature = await signMotoraFxRequest({
    secret,
    path,
    method,
    body,
    timestampSeconds: Math.floor(Date.now() / 1000),
  });
  return new Request('https://fx.invalid' + path, {
    method,
    headers: { 'content-type': 'application/json', [MOTORA_FX_SIGNATURE_HEADER]: signature },
    body: payload === undefined ? undefined : body,
  });
}

const address = (value: string) =>
  value.startsWith('C')
    ? contractStrkeyToBytes32(value).slice(2)
    : value.slice(2).padStart(64, '0');
const u32 = (value: number) => value.toString(16).padStart(8, '0');
const u256 = (value: number) => value.toString(16).padStart(64, '0');

function irisMessage(amount: number) {
  const stellar = getStellarNetworkContracts('stellar-testnet');
  const arcMessenger = EVM_PINNED_CONTRACTS.cctpV2.evmTestnet.tokenMessengerV2;
  const nonce = '11'.repeat(32);
  const message =
    '0x' +
    [
      u32(1),
      u32(27),
      u32(26),
      nonce,
      address(stellar.tokenMessengerMinter),
      address(arcMessenger),
      u256(0),
      u32(1000),
      u32(2000),
      u32(1),
      address(stellar.usdcSac),
      address(SAMPLE_ARC_WALLET),
      u256(amount),
      address(SAMPLE_STELLAR_WALLET),
      u256(0),
      u256(0),
      u256(0),
    ].join('');
  return Response.json({
    messages: [
      {
        status: 'complete',
        sourceDomain: 27,
        destinationDomain: 26,
        eventNonce: '0x' + nonce,
        message,
        attestation: '0x' + '22'.repeat(65),
      },
    ],
  });
}

describe('stellar-whatsapp-fx Worker', () => {
  test('an invalid or mismatched deployment cannot quote against the fallback chain', async () => {
    let reads = 0;
    const app = createFxApp({
      fetchImpl: async () => {
        reads++;
        throw Error('unexpected provider call');
      },
    });
    for (const config of [
      { STABLEFX_CHAIN_ID: 'invalid' },
      { STABLEFX_CHAIN_ID: '5042', STELLAR_NETWORK: 'stellar-testnet' },
      { STABLEFX_CHAIN_ID: '5042', STABLEFX_ENVIRONMENT: 'sandbox' },
      { ENVIRONMENT: 'production' },
    ]) {
      const health = await app.request('/health', {}, config);
      expect(await health.json()).toMatchObject({
        ok: false,
        network: null,
        chainId: null,
        providers: [],
        supportedAssets: [],
        pairCount: 0,
      });
      const response = await app.request(
        '/v1/fx/quote',
        {
          method: 'POST',
          body: JSON.stringify({ fromAsset: 'USDC', toAsset: 'EURC', fromAmount: '3' }),
        },
        config
      );
      expect(response.status).toBe(503);
    }
    expect(reads).toBe(0);
  });

  test('the Stellar and CCTP switches apply before a provider request and across warm requests', async () => {
    let reads = 0;
    const app = createFxApp({
      fetchImpl: async () => {
        reads++;
        throw Error('unexpected provider call');
      },
    });
    const env = {
      STELLAR_LIVE_RPC: 'false',
      STABLEFX_CHAIN_ID: '5042',
      CCTP_LIVE: 'false',
      STABLEFX_HMAC_SECRET: FX_HMAC,
    };
    expect(await (await app.request('/health', {}, env)).json()).toMatchObject({
      stellarNativePathEnabled: false,
    });
    const quote = await app.fetch(
      await signedRequest('/v1/fx/stellar-path-quote', {
        sourceAsset: 'USDC',
        destinationAsset: 'EURC',
        sourceAmount: '3',
      }),
      env
    );
    expect(quote.status).toBe(503);
    const paused = await app.fetch(await signedRequest('/v1/fx/conversions/held/advance', {}), {
      ...env,
      STELLAR_LIVE_RPC: 'true',
    });
    expect(paused.status).toBe(503);
    expect(await paused.json()).toMatchObject({ code: 'CONVERSION_NOT_CONFIGURED' });
    expect(
      await (await app.request('/health', {}, { ...env, STELLAR_LIVE_RPC: 'true' })).json()
    ).toMatchObject({ stellarNativePathEnabled: true });
    expect(reads).toBe(0);
  });

  test('live pair checks honor a delisting, network mismatch and outage across warm requests', async () => {
    const env = {
      ARC_FX_PAIRS_URL: 'https://pairs.example/contracts',
      STABLEFX_CHAIN_ID: '5042002',
    };
    let mode: 'on' | 'off' | 'wrong' | 'down' = 'on';
    const dex = createTestDexFetch();
    let quotes = 0;
    const app = createFxApp({
      chainId: 5042002,
      dexApiUrl: TEST_DEX_API_URL,
      fetchImpl: async (input, init) => {
        if (String(input).startsWith(env.ARC_FX_PAIRS_URL)) {
          expect(init?.redirect).toBe('manual');
          if (mode === 'down') return new Response('', { status: 502 });
          return Response.json({
            chainId: mode === 'wrong' ? 5042 : 5042002,
            pairs: mode === 'off' ? [] : [{ fromAsset: 'USDC', toAsset: 'AUDF' }],
          });
        }
        quotes++;
        return dex(input, init);
      },
    });
    const quote = () =>
      app.fetch(
        new Request('https://fx.example/v1/fx/quote', {
          method: 'POST',
          body: JSON.stringify({ fromAsset: 'USDC', toAsset: 'AUDF', fromAmount: '10.00' }),
        }),
        env
      );
    expect((await quote()).status).toBe(200);
    mode = 'off';
    expect((await quote()).status).toBe(400);
    mode = 'wrong';
    expect((await quote()).status).toBe(503);
    mode = 'down';
    expect((await quote()).status).toBe(503);
    expect((await app.fetch(new Request('https://fx.example/v1/fx/pairs'), env)).status).toBe(503);
    expect(quotes).toBe(1);
    mode = 'on';
    expect((await quote()).status).toBe(200);
  });
  test('quotes and executes Arc DEX conversions with fail-closed HMAC auth', async () => {
    const secret = 'fx-worker-hmac-secret-minimum-32-chars!!';
    const nowSec = 1_760_001_000;
    const now = () => new Date(nowSec * 1000);
    const { d1, close } = createSqliteBackedD1Shim();
    await ensureD1Schema(d1);
    const env = { DB: d1, STABLEFX_PRINCIPAL_ADDRESS: SAMPLE_ARC_WALLET };
    const dex = createTestDexFetch({ now });
    let executions = 0;
    const worker = () =>
      createFxApp({
        hmacSecret: secret,
        institutionalKybApproved: true,
        allowInstitutionalPrincipalFlow: true,
        chainId: 5042002,
        dexApiUrl: TEST_DEX_API_URL,
        fetchImpl: (input, init) => {
          if (String(input).endsWith('/swap')) executions++;
          return dex(input, init);
        },
        now,
      });
    const app = worker();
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
    expect(healthJson.providers).toEqual(['arc-dex']);

    const quoteBody = JSON.stringify({
      fromAsset: 'EURC',
      toAsset: 'USDC',
      fromAmount: '200.00',
      fromAddress: SAMPLE_ARC_WALLET,
      walletMode: 'institutional_principal',
      institutionalPrincipalAuthorized: true,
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
    const signed = await app.request(
      '/v1/fx/quote',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [MOTORA_FX_SIGNATURE_HEADER]: sig,
        },
        body: quoteBody,
      },
      env
    );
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
      recipientAddress: SAMPLE_ARC_WALLET,
      walletMode: 'institutional_principal',
      institutionalPrincipalAuthorized: true,
    });
    const execSig = await signMotoraFxRequest({
      secret,
      method: 'POST',
      path: '/v1/fx/execute',
      body: execBody,
      timestampSeconds: nowSec,
    });
    const execute = () =>
      worker().request(
        '/v1/fx/execute',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [MOTORA_FX_SIGNATURE_HEADER]: execSig,
          },
          body: execBody,
        },
        env
      );
    const requests = await Promise.all([execute(), execute()]);
    const executed = requests.find((r) => r.status === 202) ?? requests[0]!;
    expect(requests.map((r) => r.status)).toEqual(expect.arrayContaining([202]));
    expect(requests.every((r) => r.status === 409 || r.status === 202)).toBe(true);
    expect(executions).toBe(1);
    expect(executed.status).toBe(202);
    const execJson = (await executed.json()) as {
      ok: boolean;
      providerId: string;
      executionMode: string;
      trade: { status: string; quoteId: string };
    };
    expect(execJson.ok).toBe(true);
    expect(execJson.providerId).toBe('arc-dex');
    expect(execJson.executionMode).toBe('permissionless_dex');
    expect(execJson.trade.status).toBe('pending');
    expect(execJson.trade.quoteId).toBe(quoteJson.quote.quoteId);
    const replay = await execute();
    expect(replay.status).toBe(202);
    expect(await replay.json()).toEqual(execJson);
    const again = async (patch: Record<string, string>) => {
      const body = JSON.stringify({ ...JSON.parse(execBody), ...patch });
      const signature = await signMotoraFxRequest({
        secret,
        method: 'POST',
        path: '/v1/fx/execute',
        body,
        timestampSeconds: nowSec,
      });
      return worker().request(
        '/v1/fx/execute',
        { method: 'POST', headers: { [MOTORA_FX_SIGNATURE_HEADER]: signature }, body },
        env
      );
    };
    expect((await again({ idempotencyKey: 'exec_idem_2' })).status).toBe(409);
    expect((await again({ recipientAddress: '0x' + 'a'.repeat(40) })).status).toBe(403);
    expect((await again({ minReceiveAmount: '0.1' })).status).toBe(409);
    expect(executions).toBe(1);
    close();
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
    expect(testnetPairs.assets.some((asset) => asset.symbol === 'AUDF')).toBe(true);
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
    expect(mainnetPairs.assets.some((asset) => asset.symbol === 'CADD')).toBe(true);

    const badChain = await app.request('/v1/fx/pairs?chainId=1');
    expect(badChain.status).toBe(400);

    const audfQuote = await app.request('/v1/fx/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fromAsset: 'USDC',
        toAsset: 'AUDF',
        fromAmount: '100.00',
        chainId: 5042002,
      }),
    });
    expect(audfQuote.status).toBe(200);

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
        fromAsset: 'AUDF',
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

  test('binds a signed FX request to its consumed wallet approval and idempotency key', async () => {
    const store = createMemoryHarnessStore();
    const app = createFxApp({
      store,
      hmacSecret: FX_HMAC,
      dexApiUrl: TEST_DEX_API_URL,
      fetchImpl: createTestDexFetch(),
    });
    const post = async (payload: unknown) =>
      app.fetch(await signedRequest(conversionsPath, payload));
    expect((await createFxApp().fetch(await signedRequest(eventsPath, {}))).status).toBe(503);
    expect(
      (
        await app.fetch(
          await signedRequest(eventsPath, {}, 'incorrect-secret-value-with-minimum-length')
        )
      ).status
    ).toBe(401);
    expect((await app.request(conversionsPath + '/missing')).status).toBe(401);
    expect((await post(signedConversion)).status).toBe(403);
    await seedApproval(store);
    await Promise.all(
      [
        { fromAmount: '201' },
        { toAsset: 'GBPC' },
        { sourceBurnTxHash: 'b'.repeat(64) },
        { authorizationRef: 'other' },
        { idempotencyKey: 'other' },
        { maxSlippageBps: 51 },
        { arcWalletAddress: '0x' + '2'.repeat(40) },
        { stellarWalletAddress: 'other' },
      ].map(async (invalid) =>
        expect((await post({ ...signedConversion, ...invalid })).status).toBe(403)
      )
    );
    expect((await post({ ...signedConversion, authorizationRef: undefined })).status).toBe(400);
    expect((await post({ ...signedConversion, sourceConfirmedBySession: true })).status).toBe(400);
    expect(
      (
        await app.fetch(
          await signedRequest('/v1/fx/execute', { quoteId: 'quote', idempotencyKey: 'key' })
        )
      ).status
    ).toBe(403);
    const created = await post(signedConversion);
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({
      conversion: { status: 'authorized', authorizationRef: intentId },
    });
    const replay = await post(signedConversion);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ idempotentReplay: true });
    expect((await post({ ...signedConversion, provider: 'arc-dex' })).status).toBe(200);
    expect((await post({ ...signedConversion, provider: 'lifi' })).status).toBe(403);
    expect((await post({ ...signedConversion, spreadBps: 99 })).status).toBe(403);
  });

  test.each(['unchanged', 'lower minimum', 'higher fee'])(
    'persists reviewed terms across workers, reprices on mint (%s) and keeps a reorg tombstone',
    async (change) => {
      let move = change;
      let prices = 0;
      const store = createSqliteHarnessStore(':memory:');
      await seedApproval(store, 'submitted');
      const dex = createTestDexFetch();
      const confirmed: string[] = [];
      const reversed: string[] = [];
      let swaps = 0;
      let mints = 0;
      const mount = () => {
        const app = new Hono<{ Bindings: FxWorkerEnv }>();
        const routes = mountFxRoutes(app, {
          store,
          hmacSecret: FX_HMAC,
          dexApiUrl: TEST_DEX_API_URL,
          bridgeAdapter: {
            ...createTestBridgeAdapter(),
            async submitBurn() {
              return { txHash: sourceBurnTxHash, status: 'submitted' };
            },
            async mintDestination() {
              mints++;
              return { txHash: mintTxHash, status: 'submitted' };
            },
          },
          async fetchImpl(input, init) {
            if (String(input).endsWith('/quote')) {
              prices++;
              const response = await dex(input, init);
              if (move === 'unchanged') return response;
              const quote = (await response.json()) as Record<string, unknown>;
              return Response.json({
                ...quote,
                ...(move === 'lower minimum'
                  ? { toAmount: '179.95', minAmountOut: '179.06' }
                  : { feeAmount: '0.31' }),
              });
            }
            if (String(input).startsWith(TEST_DEX_API_URL)) {
              swaps++;
              return Response.json({
                tradeId: 'trade',
                status: 'settled',
                txHash: tradeTxHash,
                amountOut: '184.06',
              });
            }
            return Response.json({ result: null });
          },
          async onConfirmed(receipt) {
            confirmed.push(receipt.txHash + ' ' + receipt.amount + ' ' + receipt.asset);
          },
          async onReversed(receipt) {
            reversed.push(receipt.txHash);
          },
        });
        return { app, routes };
      };
      const worker = mount();
      const created = await worker.app.fetch(
        await signedRequest(conversionsPath, signedConversion)
      );
      expect(created.status).toBe(201);
      const {
        conversion: { conversionId },
      } = (await created.json()) as { conversion: { conversionId: string } };
      const path = conversionsPath + '/' + conversionId;
      const submitted = await worker.app.fetch(
        await signedRequest(path + '/advance', { action: 'run_to_completion' })
      );
      expect(submitted.status).toBe(202);
      expect(await submitted.json()).toMatchObject({
        conversion: { status: 'source_leg_submitted' },
      });
      const source = {
        network: 'stellar-testnet',
        txHash: sourceBurnTxHash,
        logIndex: 2,
        blockOrLedger: 70,
        amountMinor: '2000000000',
        asset: 'USDC',
        senderAddress: SAMPLE_STELLAR_WALLET,
        recipientAddress: null,
      } as const;
      expect(await worker.routes.onTransfer({ ...source, amountMinor: '1' })).toBe(0);
      expect(mints).toBe(0);
      if (change === 'unchanged') {
        expect(await worker.routes.onTransfer({ ...source, env: { CCTP_LIVE: 'false' } })).toBe(1);
        expect(mints).toBe(0);
        const held = await worker.app.fetch(await signedRequest(path));
        expect(await held.json()).toMatchObject({ conversion: { status: 'bridge_attested' } });
        const resumed = await worker.app.fetch(
          await signedRequest(path + '/advance', { action: 'run_to_completion' }),
          { CCTP_LIVE: 'true' }
        );
        expect(resumed.status).toBe(202);
      } else expect(await worker.routes.onTransfer(source)).toBe(1);
      expect(await worker.routes.onTransfer(source)).toBe(0);
      expect(mints).toBe(1);
      expect(await store.listWalletCashflowByTransaction(source)).toMatchObject([
        {
          logIndex: 2,
          amountMinor: source.amountMinor,
          direction: 'outflow',
          kind: 'swap_neutral',
        },
      ]);
      const { app, routes } = mount();
      const status = async () => (await app.fetch(await signedRequest(path))).json();
      expect(await status()).toMatchObject({
        conversion: { status: 'mint_submitted', destinationMintTxHash: mintTxHash },
      });
      const post = async (payload: unknown) => app.fetch(await signedRequest(eventsPath, payload));
      const mint = {
        kind: 'transfer',
        conversionId,
        network: 'arc-testnet',
        txHash: mintTxHash,
        logIndex: 3,
        blockOrLedger: 90,
        asset: 'USDC',
        amountMinor: '200000000',
        senderAddress: null,
        recipientAddress: SAMPLE_ARC_WALLET,
      };
      expect((await post({ ...mint, amountMinor: '1' })).status).toBe(409);
      expect((await post({ ...mint, network: 'arc-mainnet' })).status).toBe(409);
      expect((await post({ ...mint, txHash: tradeTxHash })).status).toBe(409);
      expect(swaps).toBe(0);
      expect(prices).toBe(0);
      if (change === 'unchanged') {
        expect(
          await routes.onTransfer({ ...source, removed: true, env: { CCTP_LIVE: 'false' } })
        ).toBe(1);
        await processGoldskyCashflowWebhookBatch({
          store,
          payload: [
            { ...mint, block_number: mint.blockOrLedger, senderAddress: '0x' + '0'.repeat(40) },
          ],
          onTransfer: async (event) => {
            await routes.onTransfer(event);
          },
        });
        expect(await status()).toMatchObject({ conversion: { status: 'reversed' } });
        expect(swaps).toBe(0);
        expect(
          await routes.onTransfer({ ...source, blockOrLedger: 71, env: { CCTP_LIVE: 'false' } })
        ).toBe(1);
        expect(swaps).toBe(0);
        expect(await status()).toMatchObject({ conversion: { status: 'destination_minted' } });
        expect(
          (await app.fetch(await signedRequest(path + '/advance', { action: 'run_to_completion' })))
            .status
        ).toBe(202);
        expect(await status()).toMatchObject({ conversion: { status: 'fx_submitted' } });
        expect(await (await post(mint)).json()).toMatchObject({ ok: true, status: 'fx_submitted' });
      } else {
        expect((await post(mint)).status).toBe(422);
        expect(swaps).toBe(0);
        expect(await status()).toMatchObject({
          conversion: {
            status: 'failed_recoverable',
            failure: { code: 'CONVERSION_SLIPPAGE_EXCEEDED', strandedLocation: 'arc_usdc' },
          },
        });
        const retry = async () =>
          app.fetch(await signedRequest(path + '/advance', { action: 'retry_fx' }));
        expect((await retry()).status).toBe(409);
        expect(swaps).toBe(0);
        move = 'unchanged';
        expect((await retry()).status).toBe(202);
      }
      expect((await post(mint)).status).toBe(200);
      expect(swaps).toBe(1);
      expect(confirmed).toEqual([]);
      const pending = await status();
      expect(pending).toMatchObject({
        conversion: { status: 'fx_submitted', fxTxHash: tradeTxHash },
      });
      expect(pending).not.toHaveProperty('conversion.actualReceivedAmount');
      const trade = {
        network: 'arc-testnet',
        txHash: tradeTxHash,
        logIndex: 8,
        blockOrLedger: 100,
        blockHash: '0x' + 'd'.repeat(64),
        asset: 'EURC',
        amountMinor: '184060000',
        senderAddress: '0x' + '3'.repeat(40),
        recipientAddress: SAMPLE_ARC_WALLET,
      } as const;
      expect(await routes.onTransfer({ ...trade, asset: 'USDC' })).toBe(0);
      expect(await routes.onTransfer({ ...trade, amountMinor: '1' })).toBe(0);
      expect(await routes.onTransfer({ ...trade, senderAddress: SAMPLE_ARC_WALLET })).toBe(0);
      expect(await routes.onTransfer({ ...trade, senderAddress: null })).toBe(0);
      expect(await routes.onTransfer(trade)).toBe(1);
      expect(await routes.onTransfer(trade)).toBe(0);
      expect(await status()).toMatchObject({ conversion: { status: 'fx_submitted' } });
      expect(confirmed).toEqual([]);
      const debit = {
        ...trade,
        asset: 'USDC',
        amountMinor: '200000000',
        senderAddress: SAMPLE_ARC_WALLET,
        recipientAddress: trade.senderAddress,
        logIndex: 6,
      };
      expect(await routes.onTransfer({ ...debit, amountMinor: '200000001' })).toBe(0);
      expect(await routes.onTransfer({ ...debit, logIndex: trade.logIndex })).toBe(0);
      expect(await routes.onTransfer({ ...debit, blockHash: '0x' + 'e'.repeat(64) })).toBe(0);
      expect(await routes.onTransfer({ ...debit, txHash: mintTxHash })).toBe(0);
      expect(confirmed).toEqual([]);
      expect(await mount().routes.onTransfer(debit)).toBe(1);
      expect(await routes.onTransfer(debit)).toBe(0);
      expect(await status()).toMatchObject({
        conversion: { status: 'completed', actualReceivedAmount: '184.06' },
      });
      expect(confirmed).toEqual([tradeTxHash + ' 184.06 EURC']);
      const removed = { network: 'arc-testnet', txHash: tradeTxHash, removed: true } as const;
      expect(await routes.onTransfer({ ...removed, network: 'arc-mainnet' })).toBe(0);
      expect(await routes.onTransfer(removed)).toBe(1);
      expect(await routes.onTransfer(removed)).toBe(0);
      expect(await routes.onTransfer(trade)).toBe(0);
      expect(await status()).toMatchObject({ conversion: { status: 'reversed' } });
      expect(confirmed).toHaveLength(1);
      expect(reversed).toEqual([tradeTxHash]);
    }
  );

  test.each([
    'before approval',
    'during attestation',
    'during mint',
    'burn removed during attestation',
    'burn removed during mint',
    'mint removed during swap',
  ])('reconciles indexed burn, mint and trade receipts %s', async (timing) => {
    const store = createSqliteHarnessStore(':memory:');
    const lateSource = timing === 'during attestation' || timing === 'during mint';
    await seedApproval(store, lateSource ? 'confirmed' : 'submitted');
    let swaps = 0;
    let mints = 0;
    const pool = '0x' + '3'.repeat(40);
    const mint = {
      tx_hash: mintTxHash,
      log_index: 3,
      block_number: 200,
      asset: 'USDC',
      amount_minor: '200000000',
      sender: '0x' + '0'.repeat(40),
      recipient: SAMPLE_ARC_WALLET,
    };
    const credit = {
      tx_hash: tradeTxHash,
      log_index: 8,
      block_number: 210,
      asset: 'EURC',
      amount_minor: '184060000',
      sender: pool,
      recipient: SAMPLE_ARC_WALLET,
    };
    const debit = {
      ...credit,
      log_index: 6,
      asset: 'USDC',
      amount_minor: '200000000',
      sender: SAMPLE_ARC_WALLET,
      recipient: pool,
    };
    const source = {
      network: 'stellar-testnet',
      tx_hash: sourceBurnTxHash,
      log_index: 1,
      ledger: 10,
      asset: 'USDC',
      amount_minor: '2000000000',
      sender: SAMPLE_STELLAR_WALLET,
      recipient: getStellarNetworkContracts('stellar-testnet').tokenMessengerMinter,
    };
    const confirmed: string[] = [],
      reversed: string[] = [];
    const dex = createTestDexFetch();
    const app = new Hono<{ Bindings: FxWorkerEnv }>();
    async function push(events: readonly unknown[]) {
      await processGoldskyCashflowWebhookBatch({
        store,
        payload: { network: 'arc-testnet', events },
        onTransfer: async (event) => {
          await routes.onTransfer(event);
        },
        onRemoval: async (event) => {
          await routes.onTransfer({ ...event, removed: true });
        },
      });
    }
    const routes = mountFxRoutes(app, {
      store,
      hmacSecret: FX_HMAC,
      dexApiUrl: TEST_DEX_API_URL,
      bridgeAdapter: {
        ...createTestBridgeAdapter(),
        async submitBurn() {
          return { txHash: sourceBurnTxHash, status: 'submitted' };
        },
        async fetchAttestation() {
          if (timing === 'during attestation') await stellar([source]);
          if (timing === 'burn removed during attestation')
            await stellar([{ ...source, removed: true }]);
          return { attestationHash: '0x' + 'b'.repeat(64), cctpNonce: '101' };
        },
        async mintDestination() {
          mints++;
          if (timing === 'during mint') await stellar([source]);
          if (timing === 'burn removed during mint') await stellar([{ ...source, removed: true }]);
          await push([{ ...mint, log_index: 2, sender: pool }, mint]);
          return { txHash: mintTxHash, status: 'submitted' };
        },
      },
      async fetchImpl(input, init) {
        if (String(input).endsWith('/quote')) return dex(input, init);
        if (!String(input).endsWith('/swap')) return Response.json({ result: null });
        swaps++;
        if (timing === 'mint removed during swap') await push([{ ...mint, removed: true }]);
        await push([{ ...debit, log_index: 5, amount_minor: '3' }, credit, debit]);
        return Response.json({
          tradeId: 'trade',
          status: 'settled',
          txHash: tradeTxHash,
          amountOut: '184.06',
        });
      },
      async onConfirmed(receipt) {
        confirmed.push(receipt.amount);
      },
      async onReversed(receipt) {
        reversed.push(receipt.txHash);
      },
    });
    const stellar = async (events: readonly unknown[]) =>
      processStellarSacCashflowWebhookBatch({
        store,
        payload: events,
        onTransfer: async (event) => {
          await routes.onTransfer(event);
        },
        onRemoval: async (event) => {
          await routes.onTransfer({ ...event, removed: true });
        },
      });
    try {
      if (!lateSource) await stellar([{ ...source, log_index: 0, amount_minor: '2' }, source]);
      const created = await app.fetch(await signedRequest(conversionsPath, signedConversion));
      const {
        conversion: { conversionId },
      } = (await created.json()) as { conversion: { conversionId: string } };
      const path = conversionsPath + '/' + conversionId;
      const advance = await app.fetch(
        await signedRequest(path + '/advance', { action: 'run_to_completion' })
      );
      if (timing.startsWith('burn removed')) {
        expect(advance.status).toBe(202);
        expect(confirmed).toEqual([]);
        expect(swaps).toBe(0);
        expect(mints).toBe(timing === 'burn removed during mint' ? 1 : 0);
        await stellar([{ ...source, ledger: 11, log_index: 9 }]);
      } else if (timing === 'mint removed during swap') {
        expect(advance.status).toBe(202);
        expect(confirmed).toEqual([]);
        await push([{ ...mint, block_number: 201, log_index: 9 }]);
      } else expect(advance.status).toBe(200);
      expect(confirmed).toEqual(['184.06']);
      expect(mints).toBe(1);
      expect(swaps).toBe(1);
      if (timing !== 'before approval') return;
      const rows = (txHash: string) =>
        store.listWalletCashflowByTransaction({ network: 'arc-testnet', txHash });
      expect((await rows(mintTxHash)).map(({ logIndex, kind }) => [logIndex, kind])).toEqual([
        [2, 'income_inflow'],
        [3, 'swap_neutral'],
      ]);
      expect((await rows(tradeTxHash)).map(({ logIndex, kind }) => [logIndex, kind])).toEqual([
        [5, 'spending_outflow'],
        [6, 'swap_neutral'],
        [8, 'swap_neutral'],
      ]);
      await push([
        { ...mint, log_index: 12, sender: pool },
        { ...credit, log_index: 10, sender: '0x' + '7'.repeat(40) },
        { ...debit, log_index: 13, recipient: '0x' + '8'.repeat(40) },
      ]);
      expect((await rows(mintTxHash)).at(-1)?.kind).toBe('income_inflow');
      expect((await rows(tradeTxHash)).slice(-2).map((row) => row.kind)).toEqual([
        'income_inflow',
        'spending_outflow',
      ]);
      await stellar([{ ...source, log_index: 0, removed: true }]);
      await push([
        { ...mint, log_index: 2, removed: true },
        { ...debit, log_index: 5, removed: true },
      ]);
      await push([
        { ...debit, removed: true },
        { ...credit, removed: true },
        { ...debit, block_number: 211, log_index: 14 },
        { ...credit, block_number: 211, log_index: 15 },
      ]);
      expect(
        (await rows(tradeTxHash))
          .filter((row) => row.kind === 'swap_neutral')
          .map((row) => row.logIndex)
      ).toEqual([14, 15]);
      expect(confirmed).toEqual(['184.06']);
      expect(reversed).toEqual([]);
      await push([{ ...mint, removed: true }]);
      expect(reversed).toEqual([tradeTxHash]);
      await push([{ ...mint, block_number: 201, log_index: 9 }]);
      expect(confirmed).toEqual(['184.06', '184.06']);
      await stellar([{ ...source, removed: true }]);
      expect(reversed).toEqual([tradeTxHash, tradeTxHash]);
    } finally {
      store.close();
    }
  });

  test('a removed burn that beat the local approval prevents any mint until its exact replacement', async () => {
    const store = createMemoryHarnessStore();
    await seedApproval(store);
    const app = new Hono<{ Bindings: FxWorkerEnv }>();
    let mints = 0;
    const routes = mountFxRoutes(app, {
      store,
      hmacSecret: FX_HMAC,
      dexApiUrl: TEST_DEX_API_URL,
      fetchImpl: createTestDexFetch(),
      bridgeAdapter: {
        ...createTestBridgeAdapter(),
        async submitBurn() {
          return { txHash: sourceBurnTxHash, status: 'submitted' };
        },
        async mintDestination() {
          mints++;
          return { status: 'submitted', txHash: mintTxHash };
        },
      },
    });
    const source = {
      network: 'stellar-testnet',
      tx_hash: sourceBurnTxHash,
      ledger: 10,
      log_index: 2,
      asset: 'USDC',
      amount_minor: '2000000000',
      sender: SAMPLE_STELLAR_WALLET,
      recipient: getStellarNetworkContracts('stellar-testnet').tokenMessengerMinter,
    };
    const push = (events: unknown[]) =>
      processStellarSacCashflowWebhookBatch({
        store,
        payload: events,
        onTransfer: async (event) => {
          await routes.onTransfer(event);
        },
        onRemoval: async (event) => {
          await routes.onTransfer({ ...event, removed: true });
        },
      });
    await push([source, { ...source, amount_minor: '4', log_index: 4 }]);
    await push([{ ...source, removed: true }]);
    const created = await app.fetch(await signedRequest(conversionsPath, signedConversion));
    const {
      conversion: { conversionId },
    } = (await created.json()) as { conversion: { conversionId: string } };
    const path = conversionsPath + '/' + conversionId;
    await app.fetch(await signedRequest(path + '/advance', { action: 'run_to_completion' }));
    expect(mints).toBe(0);
    await push([{ ...source, amount_minor: '3', ledger: 11, log_index: 5 }]);
    expect(mints).toBe(0);
    await push([{ ...source, ledger: 11, log_index: 6 }]);
    expect(mints).toBe(1);
    expect(await (await app.fetch(await signedRequest(path))).json()).toMatchObject({
      conversion: { status: 'mint_submitted' },
    });
  });

  test.each([false, true])(
    'a direct RPC confirmation binds both log positions with prior chain tombstone %s',
    async (priorRemoval) => {
      const assets = getCanonicalArcRegistry(5042002).assets;
      const pool = '0x' + '3'.repeat(40);
      const blockHash = '0x' + 'd'.repeat(64);
      const tx = {
        network: 'arc-testnet' as const,
        txHash: tradeTxHash,
        blockOrLedger: 100,
        blockHash,
      };
      const log = (
        token: string,
        sender: string,
        recipient: string,
        amount: number,
        index: number
      ) => ({
        transactionHash: tradeTxHash,
        blockHash,
        blockNumber: '0x64',
        transactionIndex: '0x0',
        address: token,
        logIndex: '0x' + index.toString(16),
        removed: false,
        topics: [ERC20_TRANSFER_EVENT_TOPIC, '0x' + address(sender), '0x' + address(recipient)],
        data: '0x' + u256(amount),
      });
      const logs = [
        log(assets.USDC!.address, SAMPLE_ARC_WALLET, pool, 200000000, 5),
        log(assets.EURC!.address, pool, SAMPLE_ARC_WALLET, 184060000, 7),
      ];
      const store = createMemoryHarnessStore();
      await seedApproval(store);
      const dex = createTestDexFetch();
      const app = new Hono<{ Bindings: FxWorkerEnv }>();
      const routes = mountFxRoutes(app, {
        store,
        hmacSecret: FX_HMAC,
        dexApiUrl: TEST_DEX_API_URL,
        bridgeAdapter: createTestBridgeAdapter(),
        async fetchImpl(input, init) {
          if (String(input).endsWith('/quote')) return dex(input, init);
          if (String(input).endsWith('/swap'))
            return Response.json({
              tradeId: 'trade',
              status: 'settled',
              txHash: tradeTxHash,
              amountOut: '184.06',
            });
          const { id, method } = JSON.parse(String(init?.body));
          return Response.json({
            jsonrpc: '2.0',
            id,
            result:
              method === 'eth_chainId'
                ? '0x4cef52'
                : {
                    transactionHash: tradeTxHash,
                    status: '0x1',
                    blockHash,
                    blockNumber: '0x64',
                    logs,
                  },
          });
        },
      });
      if (priorRemoval)
        await store.tombstoneWalletCashflowEvents({
          ...tx,
          logIndex: 5,
          reorgedAtIso: new Date().toISOString(),
        });
      const created = await app.fetch(await signedRequest(conversionsPath, signedConversion));
      const {
        conversion: { conversionId },
      } = (await created.json()) as { conversion: { conversionId: string } };
      const path = conversionsPath + '/' + conversionId;
      const advance = await app.fetch(
        await signedRequest(path + '/advance', { action: 'run_to_completion' })
      );
      expect(advance.status).toBe(priorRemoval ? 202 : 200);
      if (priorRemoval) return;
      expect(await routes.onTransfer({ ...tx, logIndex: 6, removed: true })).toBe(0);
      expect(
        await routes.onTransfer({
          ...tx,
          logIndex: 5,
          blockHash: '0x' + 'e'.repeat(64),
          removed: true,
        })
      ).toBe(0);
      expect(await routes.onTransfer({ ...tx, logIndex: 5, removed: true })).toBe(1);
      expect(await (await app.fetch(await signedRequest(path))).json()).toMatchObject({
        conversion: { status: 'reversed' },
      });
      expect((await store.listWalletCashflowByTransaction(tx)).map((row) => row.logIndex)).toEqual([
        7,
      ]);
    }
  );

  test.each([200000000, 199999999])(
    'reads Iris once per event and requires a real submitter for mint amount %i',
    async (amount) => {
      let reads = 0;
      const store = createMemoryHarnessStore();
      await seedApproval(store);
      const dex = createTestDexFetch();
      const app = createFxApp({
        store,
        hmacSecret: FX_HMAC,
        dexApiUrl: TEST_DEX_API_URL,
        async fetchImpl(input, init) {
          if (String(input).startsWith(TEST_DEX_API_URL)) return dex(input, init);
          expect(String(input)).toContain('/v2/messages/27?transactionHash=');
          reads++;
          return reads < 4 ? Response.json({ messages: [] }) : irisMessage(amount);
        },
      });
      const created = await app.fetch(await signedRequest(conversionsPath, signedConversion));
      expect(created.status).toBe(201);
      const {
        conversion: { conversionId },
      } = (await created.json()) as { conversion: { conversionId: string } };
      const path = conversionsPath + '/' + conversionId;
      const advance = async () =>
        app.fetch(await signedRequest(path + '/advance', { action: 'run_to_completion' }));
      expect((await advance()).status).toBe(202);
      expect((await advance()).status).toBe(202);
      expect(reads).toBe(1);
      const ready = async (eventId: string) =>
        app.fetch(
          await signedRequest(eventsPath, {
            kind: 'attestation_ready',
            network: 'stellar-testnet',
            txHash: sourceBurnTxHash,
            conversionId,
            eventId,
          })
        );
      expect((await ready('first')).status).toBe(200);
      expect((await ready('first')).status).toBe(200);
      expect(reads).toBe(2);
      expect((await ready('second')).status).toBe(200);
      expect((await ready('first')).status).toBe(200);
      expect(reads).toBe(3);
      const last = await ready('third');
      expect(last.status).toBe(amount === 200000000 ? 503 : 502);
      expect(reads).toBe(4);
      const status = await (await app.fetch(await signedRequest(path))).json();
      expect(status).toMatchObject({
        conversion: { status: amount === 200000000 ? 'bridge_attested' : 'failed_recoverable' },
      });
      expect(status).not.toHaveProperty('conversion.destinationMintTxHash');
      expect(status).not.toHaveProperty('conversion.actualReceivedAmount');
    }
  );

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
      if (url.includes('0xd2a530170D71a9Cfe1651Fb468E2B98F7Ed7456b')) {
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
        fromAddress: SAMPLE_ARC_WALLET,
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
        fromAddress: SAMPLE_ARC_WALLET,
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
    expect(lifiExecJson.code).toBe('PROVIDER_NOT_CONFIGURED');

    const envAutoRes = await app.fetch(
      new Request('http://localhost/v1/fx/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fromAddress: SAMPLE_ARC_WALLET,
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
          fromAddress: SAMPLE_ARC_WALLET,
          fromAsset: 'USDC',
          toAsset: 'AUDF',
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
    };

    const healthRes = await app.fetch(new Request('http://localhost/health'), liveEnv);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as {
      ok: boolean;
      providers: string[];
    };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.providers).toEqual(['lifi']);

    const lifiRes = await app.fetch(
      new Request('http://localhost/v1/fx/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fromAsset: 'EURC',
          toAsset: 'USDC',
          fromAmount: '250.00',
          fromAddress: SAMPLE_ARC_WALLET,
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
      code: 'PROVIDER_NOT_CONFIGURED',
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
    expect(horizonJson.attempts[0]).toMatchObject({
      providerId: 'lifi',
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
    });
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
          toAsset: 'AUDF',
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

  test('mountFxRoutes mounts 7 FX routes onto a host Hono app without colliding on /health and exposes getFxHealthPayload', async () => {
    interface HostEnv extends FxWorkerEnv {
      readonly HOST_FLAG?: string;
    }
    interface HostVars {
      readonly traceId: string;
    }

    const host = new Hono<{ Bindings: HostEnv; Variables: HostVars }>();
    host.get('/health', async (c) => {
      const fx = await getFxHealthPayload(c.env);
      return c.json({ ok: true, service: 'unified-api', fx });
    });

    const mounted = mountFxRoutes(host, {
      dexApiUrl: TEST_DEX_API_URL,
      fetchImpl: createTestDexFetch(),
    });

    const healthRes = await host.fetch(new Request('http://localhost/health'), {
      STABLEFX_CHAIN_ID: '5042',
    });
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as {
      ok: boolean;
      service: string;
      fx: { chainId: number; network: string; providers: string[]; pairCount: number };
    };
    expect(healthJson.service).toBe('unified-api');
    expect(healthJson.fx.chainId).toBe(5042);
    expect(healthJson.fx.network).toBe('arc-mainnet');
    expect(healthJson.fx.providers).toEqual([]);
    expect(healthJson.fx.pairCount).toBe(32);

    const handleHealth = await mounted.getHealthPayload({ STABLEFX_CHAIN_ID: '5042002' });
    expect(handleHealth.chainId).toBe(5042002);
    expect(handleHealth.network).toBe('arc-testnet');
    expect(handleHealth.providers).toEqual(['arc-dex']);

    const pairsRes = await host.request('/v1/fx/pairs?chainId=5042002');
    expect(pairsRes.status).toBe(200);

    const quoteRes = await host.request('/v1/fx/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fromAsset: 'EURC',
        toAsset: 'USDC',
        fromAmount: '100.00',
      }),
    });
    expect(quoteRes.status).toBe(200);
  });
});
