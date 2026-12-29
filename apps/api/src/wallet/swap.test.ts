import { afterEach, expect, test } from 'bun:test';
import { createD1HarnessStore, ensureD1Schema } from '@stellar-whatsapp/db';
import { createStellarWalletAdapter } from '@stellar-whatsapp/wallet-stellar';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import { exchangeWorld } from '../../../../packages/wallet-stellar/src/testing/exchange-world';
import { quoteBindings, quoteFetch } from '../testing/cash';
import { serviceClient } from '../testing/service-client';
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
  arcDeployed: false,
  passkeyCredentialId: 'owner-credential',
  passkeyPublicKeySpki: 'owner-public-key',
  passkeyRpId: 'pasillo.example',
  locale: 'en',
  holdings: [],
  passkeyCounter: 1,
};
const toEuros = {
  kind: 'quote',
  fromCurrency: 'USD',
  toCurrency: 'EUR',
  amountCents: 2499,
} as const;
const toDollars = { ...toEuros, fromCurrency: 'EUR', toCurrency: 'USD' } as const;
const thin = { usd: 200_000_000n, eur: 170_000_000n, feeBps: 10n };
const minute = 60_000;

const opened: (() => void)[] = [];
afterEach(() => {
  for (const close of opened.splice(0)) close();
});

async function fixture(
  options: { pools?: Parameters<typeof exchangeWorld>[0]; migrate?: boolean } = {}
) {
  const { d1, close, sqlite } = createSqliteBackedD1Shim();
  opened.push(close);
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
  const world = exchangeWorld({
    holdings: { [identity.stellarAddress]: { USDC: 249_900_000n, EURC: 249_900_000n } },
    ...options.pools,
  });
  let time = Date.parse('2026-12-23T09:10:00Z');
  const runtime = (changes: Partial<Parameters<typeof walletSwapRuntime>[0]> = {}) =>
    walletSwapRuntime({
      wallet,
      db: d1,
      env: { STELLAR_NETWORK: 'stellar-testnet' },
      now: () => new Date(time),
      fetchImpl: world.fetchImpl,
      stellarAdapter: createStellarWalletAdapter({ fetchImpl: world.fetchImpl }),
      canSubmit: true,
      ...changes,
    });
  const approval = (
    payload: { fromCurrency: string; toCurrency: string; amountCents: number; quoteId?: string },
    sourceChannel: 'web' | 'whatsapp' = 'web'
  ) =>
    store.stageApproval({
      now: new Date(time),
      workspaceId: identity.workspaceId,
      createdByUserId: identity.customerId,
      actionType: 'multicurrency_fx_convert',
      summary: 'Change currency',
      amountCents: payload.amountCents,
      currency: payload.fromCurrency,
      payload,
      sourceChannel,
    });
  return {
    wallet,
    world,
    runtime,
    approval,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

test('an exchange is offered in both directions or not at all', async () => {
  const { runtime, world, wallet } = await fixture();
  expect(await runtime().swapPairs()).toEqual([
    { fromCurrency: 'USD', toCurrency: 'EUR' },
    { fromCurrency: 'EUR', toCurrency: 'USD' },
  ]);
  const unavailable = [
    { canSubmit: false },
    { stellarAdapter: null },
    { wallet: { ...wallet, stellarDeployed: false } },
    { wallet: { ...wallet, stellarNetwork: 'stellar-mainnet' } },
    { wallet: { ...wallet, passkeyCredentialId: '' } },
    { env: { STELLAR_NETWORK: 'stellar-testnet', STELLAR_SOROBAN_RPC_URL: 'http://plain.test' } },
  ];
  for (const change of unavailable) expect(await runtime(change).swapPairs()).toEqual([]);
  await expect(runtime({ canSubmit: false }).quote(toEuros)).rejects.toMatchObject({
    code: 'PROVIDER_UNAVAILABLE',
    status: 503,
  });
  world.offline = true;
  expect(await runtime().swapPairs()).toEqual([]);
  await expect(runtime().quote(toEuros)).rejects.toMatchObject({ status: 503 });
});

test.each([
  ['no pool', []],
  ['an empty pool', [{ usd: 0n, eur: 0n }]],
  ['a pool where even one dollar loses more than 2%', [thin]],
])('with %s no currency is offered for exchange', async (_, pools) => {
  const { runtime } = await fixture({ pools: { pools } });
  expect(await runtime().swapPairs()).toEqual([]);
});

test.each([
  [toEuros, { receiveCents: 2121, minimumReceiveCents: 2111, feeCents: 3, rate: '0.85' }],
  [toDollars, { receiveCents: 2936, minimumReceiveCents: 2922, feeCents: 3, rate: '1.17647' }],
])(
  'a quote from $fromCurrency shows what leaves, what arrives and the cost',
  async (ask, shown) => {
    const { runtime } = await fixture();
    expect(await runtime().quote(ask)).toEqual({
      quoteId: expect.stringMatching(/^wq_/),
      fromCurrency: ask.fromCurrency,
      toCurrency: ask.toCurrency,
      amountCents: 2499,
      expiresAt: '2026-12-23T09:15:00.000Z',
      ...shown,
    });
  }
);

test('an exchange that loses more than 2% is refused before anything is approved', async () => {
  const { runtime } = await fixture({
    pools: { pools: [{ usd: 5_000_000_000n, eur: 4_250_000_000n, feeBps: 10n }] },
  });
  expect(await runtime().swapPairs()).toHaveLength(2);
  expect(await runtime().quote({ ...toEuros, amountCents: 500 })).toMatchObject({
    amountCents: 500,
  });
  await expect(runtime().quote(toEuros)).rejects.toMatchObject({
    code: 'EXCHANGE_TOO_COSTLY',
    status: 409,
  });
});

test('only dollars and euros change, and never into themselves', async () => {
  const { runtime } = await fixture();
  for (const toCurrency of ['USD', 'MXN', 'XXX'])
    await expect(runtime().quote({ ...toEuros, toCurrency })).rejects.toMatchObject({
      code: 'INVALID_PAIR',
      status: 400,
    });
});

test('a reviewed quote survives a new Worker and can be used exactly once by its owner', async () => {
  const { runtime, wallet, approval, world } = await fixture();
  const first = await runtime().quote(toDollars);
  const other = runtime({ wallet: { ...wallet, workspaceId: 'someone-else' } });
  await expect(other.lockQuote(first.quoteId)).rejects.toMatchObject({ code: 'QUOTE_UNAVAILABLE' });
  const results = await Promise.allSettled([
    runtime().lockQuote(first.quoteId),
    runtime().lockQuote(first.quoteId),
  ]);
  expect(results.filter((res) => res.status === 'fulfilled')).toHaveLength(1);
  const staged = await approval(first);
  world.pools[0]!.reserves.USDC *= 2n;
  const approved = await runtime().forApproval(staged);
  expect(approved).toEqual({
    network: 'stellar-testnet',
    walletAddress: identity.stellarAddress,
    fromCurrency: 'EUR',
    toCurrency: 'USD',
    poolIndex: world.pools[0]!.index,
    fromAmount: '24.99',
    toAmount: '29.3697373',
    minReceiveAmount: '29.2228886',
    rate: '1.17647',
    feeAmount: '0.0257097',
    expiresAt: first.expiresAt,
  });
  await expect(runtime().forApproval({ ...staged, id: 'wrong' })).rejects.toMatchObject({
    code: 'QUOTE_UNAVAILABLE',
  });
});

test('an approval cannot change the amount or the currencies the customer reviewed', async () => {
  const { runtime, approval } = await fixture();
  const quote = await runtime().quote(toEuros);
  await runtime().lockQuote(quote.quoteId);
  const staged = await approval(quote);
  const changed = [
    { amountCents: 2498, payload: { ...quote, amountCents: 2498 } },
    { currency: 'EUR', payload: { ...quote, fromCurrency: 'EUR', toCurrency: 'USD' } },
    { payload: { ...quote, toCurrency: 'USD' } },
    { payload: { ...quote, quoteId: undefined } },
    { currency: 'EUR' },
    { status: 'approved' as const },
    { workspaceId: 'someone-else' },
  ];
  for (const change of changed)
    await expect(runtime().forApproval({ ...staged, ...change })).rejects.toMatchObject({
      code: 'QUOTE_UNAVAILABLE',
    });
  expect(await runtime().forApproval(staged)).toMatchObject({ toAmount: '21.2197287' });
});

test('a quote is good for five minutes and a request made in chat is priced when it is approved', async () => {
  const { runtime, approval, advance, world } = await fixture();
  const quote = await runtime().quote(toEuros);
  const staged = await approval(toDollars, 'whatsapp');
  advance(5 * minute);
  await expect(runtime().lockQuote(quote.quoteId)).rejects.toMatchObject({
    code: 'QUOTE_UNAVAILABLE',
  });
  world.pools[0]!.reserves.USDC *= 2n;
  const terms = await runtime().forApproval(staged);
  expect(terms).toMatchObject({
    fromCurrency: 'EUR',
    toCurrency: 'USD',
    fromAmount: '24.99',
    expiresAt: '2026-12-23T09:20:00.000Z',
  });
  expect(Number(terms.toAmount)).toBeCloseTo(58.74, 2);
});

test('the money must be there in the currency that leaves, and a failed check keeps the quote', async () => {
  const { runtime, approval, world } = await fixture({
    pools: { holdings: { [identity.stellarAddress]: { USDC: 990_000_000n, EURC: 249_899_999n } } },
  });
  const quote = await runtime().quote(toDollars);
  const inChat = await approval(toDollars, 'whatsapp');
  await expect(runtime().lockQuote(quote.quoteId)).rejects.toMatchObject({
    code: 'INSUFFICIENT_BALANCE',
  });
  await expect(runtime().forApproval(inChat)).rejects.toMatchObject({
    code: 'INSUFFICIENT_BALANCE',
  });
  world.offline = true;
  await expect(runtime().lockQuote(quote.quoteId)).rejects.toMatchObject({
    provider: 'WALLET_BALANCES',
  });
  world.offline = false;
  world.holdings.get(identity.stellarAddress)!.EURC += 1n;
  expect(await runtime().lockQuote(quote.quoteId)).toEqual(quote);
  expect(await runtime().forApproval(inChat)).toMatchObject({ fromCurrency: 'EUR' });
});

test('the migrated wallet database can price and bind a quote', async () => {
  const { runtime } = await fixture({ migrate: true });
  const quote = await runtime().quote(toEuros);
  expect(await runtime().lockQuote(quote.quoteId)).toEqual(quote);
});

test('a cash pickup paid from euros is priced by the pool that would change them', async () => {
  const world = exchangeWorld();
  const cash = quoteFetch();
  const app = serviceClient({
    fetchImpl: Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) =>
        String(input).includes('moneygram') ? cash(input) : world.fetchImpl(input, init),
      { preconnect: () => {} }
    ),
  });
  const ask = async () => {
    const response = await app.fetch(
      new Request('https://pasillo.example/v1/ramp/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sendAmountCents: 10_000,
          sendCurrency: 'EUR',
          destinationCountry: 'EC',
        }),
      }),
      quoteBindings
    );
    return { status: response.status, body: await response.json() };
  };
  expect(await ask()).toMatchObject({
    status: 200,
    body: {
      quote: {
        corridor: 'EU-EC',
        requiresStableFx: false,
        feeCents: 84,
        receiveAmountCents: 11_667,
      },
    },
  });
  world.pools.length = 0;
  expect(await ask()).toMatchObject({ status: 502, body: { code: 'RAMP_FX_UNAVAILABLE' } });
});
