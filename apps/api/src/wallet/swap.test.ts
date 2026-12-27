import { expect, test } from 'bun:test';
import { createD1HarnessStore, ensureD1Schema } from '@stellar-whatsapp/db';
import { createEvmWalletAdapter } from '@stellar-whatsapp/wallet-evm';
import { createStellarWalletAdapter } from '@stellar-whatsapp/wallet-stellar';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import type { ApiWorkerEnv } from '../app';
import { createFxApp } from '../fx/routes';
import { savingsRpc } from '../testing/savings-rpc';
import { signMotoraFxRequest, MOTORA_FX_SIGNATURE_HEADER } from '../fx/stablefx';
import { walletSwapRuntime } from './swap';

const identity = {
  customerId: 'alice',
  workspaceId: 'private-alice',
  whatsappUserId: null,
  displayName: 'Alice',
  stellarNetwork: 'stellar-testnet',
  stellarAddress: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
  stellarDeployed: true,
  arcNetwork: 'arc-testnet',
  arcAddress: '0x' + 'af'.repeat(20),
  arcDeployed: true,
  passkeyCredentialId: 'owner-credential',
  passkeyPublicKeySpki: 'owner-public-key',
  passkeyRpId: 'pasillo.example',
  locale: 'en',
  holdings: [],
  passkeyCounter: 1,
};
const action = {
  kind: 'quote',
  fromCurrency: 'USD',
  toCurrency: 'EUR',
  amountCents: 2499,
} as const;
const secret = 'test-hmac-no-real-spending-allowed';

async function fixture(
  options: {
    toAsset?: string;
    migrate?: boolean;
    deployed?: boolean;
    without?: 'feeAmount' | 'expiresAt';
  } = {}
) {
  const { d1, close, sqlite } = createSqliteBackedD1Shim();
  if (options.migrate) {
    const files = ['0017_wallet_commands', '0018_wallet_quotes'];
    const migrations = await Promise.all(
      files.map((file) =>
        Bun.file(
          new URL('../../../../packages/db/migrations/' + file + '.sql', import.meta.url)
        ).text()
      )
    );
    for (const sql of migrations) sqlite.exec(sql);
  }
  await ensureD1Schema(d1);
  const store = createD1HarnessStore(d1);
  const wallet = await store.upsertCustomerWallet(identity);
  let time = Date.parse('2026-04-23T09:10:00Z');
  const now = () => new Date(time);
  const env: ApiWorkerEnv = {
    STELLAR_NETWORK: 'stellar-testnet',
    STABLEFX_CHAIN_ID: '5042002',
    STABLEFX_HMAC_SECRET: secret,
    ARC_SPONSOR_PRIVATE_KEY: '0x' + '45'.repeat(32),
    ARC_DEX_API_URL: 'https://provider.test',
    STELLAR_ALLOW_CCTP_CONTRACTS: 'true',
  };
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (req.url === 'https://provider.test/quote') {
      const body = await req.json();
      expect(body).toMatchObject({
        fromAmount: '24.99',
        fromAsset: 'USDC',
        toAsset: options.toAsset ?? 'EURC',
      });
      const quote = {
        quoteId: 'upstream-1',
        toAmount: '22.967154',
        minAmountOut: '22.895521',
        rate: '0.919054',
        feeAmount: '0.04',
        expiresAt: '2026-04-23T09:11:00.000Z',
      };
      return Response.json({
        ...quote,
        ...(options.without ? { [options.without]: undefined } : {}),
      });
    }
    if (req.url.includes('rpc.testnet.arc'))
      return Response.json({
        jsonrpc: '2.0',
        id: 1,
        result:
          JSON.parse(String(init?.body)).method === 'eth_chainId'
            ? '0x4cef52'
            : options.deployed === false
              ? '0x'
              : '0x6001',
      });
    throw new Error('Unexpected provider');
  }) as typeof fetch;
  const evmAdapter = createEvmWalletAdapter({
    resolveAccount: async () => wallet.arcAddress as `0x${string}`,
    fetchImpl,
    now,
  });
  const app = createFxApp({ now, fetchImpl });
  const requestFxJson = async (path: string, payload?: Record<string, unknown>) => {
    const body = payload ? JSON.stringify(payload) : '';
    const method = payload ? 'POST' : 'GET';
    const signature = await signMotoraFxRequest({
      secret,
      path,
      body,
      method,
      timestampSeconds: Math.floor(time / 1000),
    });
    return app.request(
      path,
      { method, headers: { [MOTORA_FX_SIGNATURE_HEADER]: signature }, body: body || undefined },
      env
    );
  };
  return {
    store,
    wallet,
    env,
    close,
    advance: (ms: number) => {
      time += ms;
    },
    options: {
      store,
      wallet,
      db: d1,
      env,
      now,
      fetchImpl,
      evmAdapter,
      stellarAdapter: createStellarWalletAdapter({
        fetchImpl: savingsRpc({ liquid: 250_000_000n }),
      }),
      requestFxJson,
      canSubmit: true,
    },
  };
}

test('swaps debit the main account and a failed balance check leaves the quote available', async () => {
  const { options, store, close } = await fixture();
  try {
    const values = { liquid: 249_899_999n };
    const client = await walletSwapRuntime({
      ...options,
      stellarAdapter: createStellarWalletAdapter({ fetchImpl: savingsRpc(values) }),
    });
    const quote = await client.quote(action);
    const offline = await walletSwapRuntime({ ...options, stellarAdapter: null });
    await expect(offline.lockQuote(quote.quoteId)).rejects.toMatchObject({
      provider: 'WALLET_BALANCES',
    });
    await expect(client.lockQuote(quote.quoteId)).rejects.toMatchObject({
      code: 'INSUFFICIENT_BALANCE',
    });
    const approval = await store.stageApproval({
      now: options.now(),
      workspaceId: identity.workspaceId,
      createdByUserId: identity.customerId,
      actionType: 'multicurrency_fx_convert',
      summary: 'Change currency',
      amountCents: action.amountCents,
      currency: action.fromCurrency,
      payload: { ...action },
      sourceChannel: 'whatsapp',
    });
    await expect(client.forApproval(approval)).rejects.toMatchObject({
      code: 'INSUFFICIENT_BALANCE',
    });
    values.liquid = 249_900_000n;
    expect(await client.lockQuote(quote.quoteId)).toEqual(quote);
    expect(await client.forApproval(approval)).toMatchObject({
      arcWalletAddress: identity.arcAddress,
    });
  } finally {
    close();
  }
});

test('a reviewed quote survives a new Worker and can be used exactly once by its owner', async () => {
  const { options, store, close } = await fixture();
  try {
    const client = await walletSwapRuntime(options);
    expect(client.swapPairs).toContainEqual({
      fromCurrency: 'USD',
      toCurrency: 'EUR',
      toAsset: 'EURC',
      issuer: 'Circle',
    });
    expect(
      client.swapPairs.every((pair) => pair.fromCurrency === 'USD' && pair.toCurrency !== 'USD')
    ).toBe(true);
    const first = await client.quote(action);
    expect(first).toMatchObject({
      amountCents: 2499,
      fromCurrency: 'USD',
      toCurrency: 'EUR',
      receiveCents: 2296,
      receiveAmount: '22.967154',
      fromAsset: 'USDC',
      toAsset: 'EURC',
      feeCents: 4,
      feeAmount: '0.04',
      minimumReceiveCents: 2289,
      minReceiveAmount: '22.895521',
      rate: '0.919054',
      expiresAt: '2026-04-23T09:11:00.000Z',
    });
    const restarted = await walletSwapRuntime(options);
    const other = await walletSwapRuntime({
      ...options,
      wallet: { ...options.wallet, workspaceId: 'someone-else' },
    });
    await expect(other.lockQuote(first.quoteId)).rejects.toMatchObject({
      code: 'QUOTE_UNAVAILABLE',
    });
    const results = await Promise.allSettled([
      client.lockQuote(first.quoteId),
      restarted.lockQuote(first.quoteId),
    ]);
    expect(results.filter((res) => res.status === 'fulfilled')).toHaveLength(1);
    const approval = await store.stageApproval({
      now: options.now(),
      workspaceId: identity.workspaceId,
      createdByUserId: identity.customerId,
      actionType: 'multicurrency_fx_convert',
      summary: 'Change currency',
      amountCents: 2499,
      currency: 'USD',
      payload: { ...first },
      sourceChannel: 'web',
    });
    const approved = await restarted.forApproval(approval);
    expect(approved).toMatchObject({
      minReceiveAmount: '22.895521',
      toAsset: 'EURC',
      fromAmount: '24.99',
      arcWalletAddress: identity.arcAddress,
    });
    await expect(restarted.forApproval({ ...approval, id: 'wrong' })).rejects.toMatchObject({
      code: 'QUOTE_UNAVAILABLE',
    });
  } finally {
    close();
  }
});

test('a customer cannot swap after expiry, with a missing settlement key or to a mismatched Arc account', async () => {
  const { options, advance, close } = await fixture();
  try {
    const client = await walletSwapRuntime(options);
    const preview = await client.quote(action);
    advance(60_000);
    await expect(client.lockQuote(preview.quoteId)).rejects.toMatchObject({
      code: 'QUOTE_UNAVAILABLE',
    });
    const { ARC_SPONSOR_PRIVATE_KEY: ignored, ...env } = options.env;
    expect(ignored).toBeDefined();
    const unconfigured = await walletSwapRuntime({ ...options, env });
    expect(unconfigured.swapPairs).toEqual([]);
    await expect(unconfigured.quote(action)).rejects.toMatchObject({ status: 503 });
    const other = await walletSwapRuntime({
      ...options,
      wallet: { ...options.wallet, arcAddress: '0x' + 'ae'.repeat(20) },
    });
    await expect(other.quote(action)).rejects.toMatchObject({ status: 503 });
    await expect(client.quote({ ...action, toCurrency: 'XXX' })).rejects.toMatchObject({
      code: 'INVALID_PAIR',
    });
  } finally {
    close();
  }
});

test('the migrated wallet database can price and bind a quote', async () => {
  const { options, close } = await fixture({ migrate: true });
  try {
    const client = await walletSwapRuntime(options);
    const quote = await client.quote(action);
    expect(await client.lockQuote(quote.quoteId)).toEqual(quote);
  } finally {
    close();
  }
});

test('an undeployed Arc account cannot receive a swap', async () => {
  const { options, close } = await fixture({ deployed: false });
  try {
    const client = await walletSwapRuntime(options);
    await expect(client.quote(action)).rejects.toMatchObject({ status: 503 });
    const unlinked = await walletSwapRuntime({
      ...options,
      wallet: { ...options.wallet, arcDeployed: false },
    });
    expect(unlinked.swapPairs).toEqual([]);
  } finally {
    close();
  }
});

test.each(['feeAmount', 'expiresAt'] as const)(
  'a missing provider %s makes a quote unavailable',
  async (without) => {
    const { options, close } = await fixture({ without });
    try {
      const client = await walletSwapRuntime(options);
      await expect(client.quote(action)).rejects.toMatchObject({ status: 503 });
    } finally {
      close();
    }
  }
);

test('the selected issuer follows a swap through a restart and cannot be substituted at approval', async () => {
  const { options, store, close } = await fixture({ toAsset: 'EURAU' });
  try {
    const client = await walletSwapRuntime(options);
    expect(client.swapPairs).toContainEqual({
      fromCurrency: 'USD',
      toCurrency: 'EUR',
      toAsset: 'EURAU',
      issuer: 'AllUnity',
    });
    await expect(client.quote({ ...action, toAsset: 'AUDF' })).rejects.toMatchObject({
      code: 'INVALID_PAIR',
    });
    const chosen = await client.quote({ ...action, toAsset: 'EURAU' });
    expect(chosen).toMatchObject({ toCurrency: 'EUR', toAsset: 'EURAU', issuer: 'AllUnity' });
    await client.lockQuote(chosen.quoteId);
    const approval = await store.stageApproval({
      now: options.now(),
      workspaceId: identity.workspaceId,
      createdByUserId: identity.customerId,
      actionType: 'multicurrency_fx_convert',
      summary: 'Swap',
      amountCents: action.amountCents,
      currency: action.fromCurrency,
      payload: { ...chosen },
      sourceChannel: 'web',
    });
    const restarted = await walletSwapRuntime(options);
    await expect(
      restarted.forApproval({ ...approval, payload: { ...chosen, toAsset: 'EURC' } })
    ).rejects.toMatchObject({ code: 'QUOTE_UNAVAILABLE' });
    expect(await restarted.forApproval(approval)).toMatchObject({
      toCurrency: 'EUR',
      toAsset: 'EURAU',
    });
    expect(
      await restarted.forApproval({
        ...approval,
        sourceChannel: 'whatsapp',
        payload: { ...action, toAsset: 'EURAU' },
      })
    ).toMatchObject({ toAsset: 'EURAU' });
  } finally {
    close();
  }
});
