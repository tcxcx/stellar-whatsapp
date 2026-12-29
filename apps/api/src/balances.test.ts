import { expect, test } from 'bun:test';
import { Address, nativeToScVal, Transaction } from '@stellar/stellar-sdk';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { EVM_PINNED_CONTRACTS } from '@stellar-whatsapp/wallet-evm';
import {
  createStellarWalletAdapter,
  STELLAR_PINNED_CONTRACTS,
} from '@stellar-whatsapp/wallet-stellar';
import { readWalletBalanceContext, unavailableAccounts } from '@stellar-whatsapp/intelligence';
import { resolveLiveCustomerBalances } from './balances';
import { createPasilloWalletPortfolioProvider } from './pasillo-wiring';

const stellarAddress = 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S';
const arcAddress = '0x1111111111111111111111111111111111111111';

async function linkedWallet(input: {
  stellarAddress?: string;
  arcAddress?: string;
  arcNetwork?: string;
  arcDeployed?: boolean;
}) {
  const store = createMemoryHarnessStore();
  const wallet = await store.upsertCustomerWallet({
    workspaceId: 'workspace',
    customerId: 'customer',
    whatsappUserId: 'sender',
    displayName: 'Customer',
    stellarNetwork: 'stellar-mainnet',
    stellarAddress: input.stellarAddress ?? '',
    stellarDeployed: Boolean(input.stellarAddress),
    arcNetwork: input.arcNetwork ?? 'arc-mainnet',
    arcAddress: input.arcAddress ?? '',
    arcDeployed: input.arcDeployed ?? Boolean(input.arcAddress),
    passkeyCredentialId: 'cred',
    passkeyPublicKeySpki: 'spki',
    passkeyRpId: 'wallet.example',
    passkeyCounter: 0,
    holdings: [],
  });
  return {
    store,
    workspaceId: wallet.workspaceId,
    actorId: wallet.customerId,
    scope: 'personal' as const,
    liveOnly: true,
  };
}

test('a euro-only wallet keeps its native balance when the portfolio has no dollar quote', async () => {
  const wallet = await linkedWallet({ stellarAddress });
  const stellarAdapter = createStellarWalletAdapter();
  stellarAdapter.getBalances = async () => [
    {
      asset: 'EURC',
      decimals: 7,
      rawAmount: '2345600000',
      displayCurrency: 'EUR',
      displayAmountCents: 23456,
    },
  ];
  const input = { ...wallet, stellarAdapter, now: () => new Date() };
  const live = await resolveLiveCustomerBalances(input);
  expect(live.primaryCurrency).toBe('EUR');
  expect(live.totalAvailableCents).toBe(23456);
  const portfolio = await createPasilloWalletPortfolioProvider(input)(wallet);
  expect(portfolio?.totalDisplayUsdCents).toBeNull();
  expect(portfolio?.balances).toEqual([{ currency: 'EUR', formattedAmount: '€234.56' }]);
});

test('only a valid Stellar zero confirms an empty wallet', async () => {
  const wallet = await linkedWallet({ stellarAddress });
  const read = (results: { xdr: string }[]) =>
    resolveLiveCustomerBalances({
      ...wallet,
      fetchImpl: async () => Response.json({ result: { results } }),
    });
  const zero = await read([{ xdr: nativeToScVal(0n, { type: 'i128' }).toXdr('base64') }]);
  expect(zero.rpcErrors).toBeUndefined();
  expect(zero.balances).toEqual([]);
  expect((await read([])).rpcErrors).toMatchObject([{ network: 'stellar-mainnet' }]);
  const malformed = await read([{ xdr: nativeToScVal(false).toXdr('base64') }]);
  expect(malformed.rpcErrors).toMatchObject([{ network: 'stellar-mainnet' }]);
  const overflow = nativeToScVal((BigInt(Number.MAX_SAFE_INTEGER) + 1n) * 100_000n, {
    type: 'i128',
  });
  expect((await read([{ xdr: overflow.toXdr('base64') }])).rpcErrors).toMatchObject([
    { network: 'stellar-mainnet' },
  ]);
});

test('mainnet balances reject a testnet RPC even when it returns plausible funds', async () => {
  const wallet = await linkedWallet({ arcAddress });
  const methods: string[] = [];
  const live = await resolveLiveCustomerBalances({
    ...wallet,
    arcRpcUrl: 'https://rpc.invalid',
    fetchImpl: async (_, init) => {
      const { method, id } = JSON.parse(String(init?.body));
      methods.push(method);
      return Response.json({
        jsonrpc: '2.0',
        id,
        result: method === 'eth_chainId' ? '0x4cef52' : '0x' + '1e8480'.padStart(64, '0'),
      });
    },
  });
  expect(live.rpcErrors).toMatchObject([{ network: 'arc-mainnet' }]);
  expect(live.balances).toEqual([]);
  expect(methods).toEqual(['eth_chainId']);
});

test('an empty Arc contract reply is unavailable while an encoded zero is empty', async () => {
  const wallet = await linkedWallet({ arcAddress });
  const read = (result: string) =>
    resolveLiveCustomerBalances({
      ...wallet,
      fetchImpl: async (_, init) =>
        Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: JSON.parse(String(init?.body)).method === 'eth_chainId' ? '0x13b2' : result,
        }),
    });
  const zero = await read(`0x${'0'.repeat(64)}`);
  expect(zero.rpcErrors).toBeUndefined();
  expect(zero.balances).toEqual([]);
  expect((await read('0x')).rpcErrors).toMatchObject([{ network: 'arc-mainnet' }]);
  expect((await read('0x1')).rpcErrors).toMatchObject([{ network: 'arc-mainnet' }]);
});

test('live Arc balances reject amounts that cannot be represented safely in cents', async () => {
  const wallet = await linkedWallet({ arcAddress });
  const raw = (BigInt(Number.MAX_SAFE_INTEGER) + 1n) * 10_000n;
  const result = `0x${raw.toString(16).padStart(64, '0')}`;
  const live = await resolveLiveCustomerBalances({
    ...wallet,
    fetchImpl: async (_, init) =>
      Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: JSON.parse(String(init?.body)).method === 'eth_chainId' ? '0x13b2' : result,
      }),
  });
  expect(live.rpcErrors).toMatchObject([{ network: 'arc-mainnet' }]);
});

test('a mainnet wallet reads its pinned networks even with testnet RPC overrides', async () => {
  const wallet = await linkedWallet({ stellarAddress, arcAddress });
  const urls = new Set<string>();
  const live = await resolveLiveCustomerBalances({
    ...wallet,
    sorobanRpcUrl: STELLAR_PINNED_CONTRACTS.testnet.sorobanRpcUrl,
    arcRpcUrl: EVM_PINNED_CONTRACTS.networks['arc-testnet'].rpcUrl,
    goldskyEdgeApiKey: 'fixture',
    fetchImpl: async (url, init) => {
      urls.add(String(url));
      const { method, params } = JSON.parse(String(init?.body));
      if (method === 'simulateTransaction') {
        const net = STELLAR_PINNED_CONTRACTS.mainnet;
        const [op] = new Transaction(params.transaction, net.networkPassphrase).operations;
        if (
          op?.type !== 'invokeHostFunction' ||
          op.func.type !== 'hostFunctionTypeInvokeContract'
        ) {
          throw new Error('Expected a Stellar balance query');
        }
        const token = Address.fromScAddress(op.func.invokeContract.contractAddress).toString();
        const amount = token === net.eurcSac ? 15_000_000n : 10_000_000n;
        const xdr = nativeToScVal(amount, { type: 'i128' }).toXdr('base64');
        return Response.json({ result: { results: [{ xdr }] } });
      }
      if (method === 'eth_chainId')
        return Response.json({ jsonrpc: '2.0', id: 1, result: '0x13b2' });
      return Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: `0x${2_000_000n.toString(16).padStart(64, '0')}`,
      });
    },
  });
  expect(urls).toEqual(
    new Set([
      STELLAR_PINNED_CONTRACTS.mainnet.sorobanRpcUrl,
      EVM_PINNED_CONTRACTS.networks['arc-mainnet'].rpcUrl,
    ])
  );
  expect(live.rpcErrors).toBeUndefined();
  expect(live.totalUsdCents).toBe(100);
  expect(
    live.balances
      .filter((row) => row.currency === 'EUR')
      .map((row) => [row.assetCode, row.network, row.availableCents])
  ).toEqual(
    expect.arrayContaining([
      ['EURC', 'stellar-mainnet', 150],
      ['EURC', 'arc-mainnet', 200],
      ['EURAU', 'arc-mainnet', 200],
    ])
  );
  expect(live.totalEurCents).toBe(150);
});

/** $100 in the main account and €2 in the other one, on a network that can be down. */
function accountsRpc(down: readonly ('primary' | 'secondary')[]): typeof fetch {
  const offline = () => new Response('unavailable', { status: 503 });
  return Object.assign(
    async (_url: RequestInfo | URL, init?: RequestInit) => {
      const { method, params, id } = JSON.parse(String(init?.body));
      if (method === 'simulateTransaction') {
        if (down.includes('primary')) return offline();
        const net = STELLAR_PINNED_CONTRACTS.mainnet;
        const [op] = new Transaction(params.transaction, net.networkPassphrase).operations;
        if (op?.type !== 'invokeHostFunction' || op.func.type !== 'hostFunctionTypeInvokeContract')
          throw new Error('Expected a Stellar balance query');
        const token = Address.fromScAddress(op.func.invokeContract.contractAddress).toString();
        const amount = token === net.eurcSac ? 0n : 1_000_000_000n;
        const xdr = nativeToScVal(amount, { type: 'i128' }).toXdr('base64');
        return Response.json({ result: { results: [{ xdr }] } });
      }
      if (down.includes('secondary')) return offline();
      const euros = EVM_PINNED_CONTRACTS.networks['arc-mainnet'].eurcAddress.toLowerCase();
      const amount =
        method === 'eth_call' && params[0].to.toLowerCase() === euros ? 2_000_000n : 0n;
      return Response.json({
        jsonrpc: '2.0',
        id,
        result: method === 'eth_chainId' ? '0x13b2' : `0x${amount.toString(16).padStart(64, '0')}`,
      });
    },
    { preconnect: fetch.preconnect }
  );
}

test('an outage of one network keeps the money on the other in view and never shows a zero for it', async () => {
  const wallet = await linkedWallet({ stellarAddress, arcAddress });
  const dollars = { currency: 'USD', availableCents: 10_000 };
  const euros = { currency: 'EUR', availableCents: 200 };
  const without = (...down: ('primary' | 'secondary')[]) => {
    const fetchImpl = accountsRpc(down);
    const stellarAdapter = createStellarWalletAdapter({ fetchImpl });
    return { ...wallet, fetchImpl, stellarAdapter, now: () => new Date() };
  };

  const withoutSecond = without('secondary');
  const main = await resolveLiveCustomerBalances(withoutSecond);
  expect(unavailableAccounts(main)).toEqual(['secondary']);
  expect(main.currencies).toEqual([dollars, { currency: 'EUR', availableCents: 0 }]);
  expect(main.balances).toMatchObject([dollars]);
  expect(await readWalletBalanceContext(main)).toMatchObject({
    status: 'live',
    accounts: [{ account: 'primary', ...dollars }],
    unavailableAccounts: ['secondary'],
    totalsByCurrency: [{ currency: 'USD', totalCents: 10_000 }],
    totalNetWorthUsdCents: 10_000,
    liquidUsdCents: 10_000,
    liquidEurCents: 0,
  });
  const portfolio = await createPasilloWalletPortfolioProvider(withoutSecond)(wallet);
  expect(portfolio?.balances).toEqual([{ currency: 'USD', formattedAmount: '$100.00' }]);
  expect(portfolio?.totalDisplayUsdCents).toBe(10_000);

  const second = await resolveLiveCustomerBalances(without('primary'));
  expect(unavailableAccounts(second)).toEqual(['primary']);
  expect(second.currencies).toEqual([]);
  expect(second.balances).toMatchObject([euros]);
  expect(await readWalletBalanceContext(second)).toMatchObject({
    status: 'unavailable',
    accounts: [{ account: 'secondary', ...euros }],
    totalNetWorthUsdCents: null,
    liquidUsdCents: null,
    liquidEurCents: null,
  });

  const nothing = without('primary', 'secondary');
  const unknown = await resolveLiveCustomerBalances(nothing);
  expect(unavailableAccounts(unknown)).toEqual(['primary', 'secondary']);
  expect(unknown.currencies).toEqual([]);
  await expect(createPasilloWalletPortfolioProvider(nothing)(wallet)).rejects.toMatchObject({
    code: 'PROVIDER_NOT_CONFIGURED',
  });
});

test('money in the second account is listed apart and never counted as money to use', async () => {
  const wallet = await linkedWallet({ stellarAddress, arcAddress });
  const fetchImpl = accountsRpc([]);
  const live = await resolveLiveCustomerBalances({
    ...wallet,
    fetchImpl,
    stellarAdapter: createStellarWalletAdapter({ fetchImpl }),
  });
  expect(unavailableAccounts(live)).toEqual([]);
  expect(live.balances).toMatchObject([
    { network: 'stellar-mainnet', currency: 'USD', availableCents: 10_000 },
    { network: 'arc-mainnet', currency: 'EUR', availableCents: 200 },
  ]);
  expect(live.currencies).toEqual([
    { currency: 'USD', availableCents: 10_000 },
    { currency: 'EUR', availableCents: 0 },
  ]);
  expect(await readWalletBalanceContext(live)).toMatchObject({
    status: 'live',
    accounts: [
      { account: 'primary', currency: 'USD', availableCents: 10_000 },
      { account: 'secondary', currency: 'EUR', availableCents: 200 },
    ],
    totalNetWorthUsdCents: 10_000,
    unquotedCurrencies: [],
  });
});

test('the portfolio cannot mix test funds with a mainnet balance', async () => {
  const linked = await linkedWallet({ stellarAddress, arcAddress, arcNetwork: 'arc-testnet' });
  let calls = 0;
  const fetchImpl: typeof fetch = Object.assign(
    async () => {
      calls++;
      return Response.json({});
    },
    { preconnect: fetch.preconnect }
  );
  await expect(resolveLiveCustomerBalances({ ...linked, fetchImpl })).rejects.toThrow(
    'No live balance source'
  );
  const read = await resolveLiveCustomerBalances({ ...linked, liveOnly: false, fetchImpl });
  expect(read.balances).toEqual([]);
  expect(read.rpcErrors).toMatchObject([{ network: 'wallet' }]);
  expect(calls).toBe(0);
});

test('a wallet with an unknown network cannot silently query testnet', async () => {
  const wallet = await linkedWallet({ arcAddress, arcNetwork: 'unknown' });
  await expect(
    resolveLiveCustomerBalances({
      ...wallet,
      fetchImpl: async () => Response.json({ result: `0x${'0'.repeat(64)}` }),
    })
  ).rejects.toThrow();
});
test('a live empty balance cannot be replaced by stale holdings, and workspace access resolves only the owner', async () => {
  const wallet = await linkedWallet({ stellarAddress });
  const original = await wallet.store.getCustomerWallet(wallet.actorId);
  await wallet.store.upsertCustomerWallet({
    ...original!,
    holdings: [
      {
        synthetic: false,
        currencyCode: 'USD',
        tokenSymbol: 'USDC',
        network: 'stellar-mainnet',
        decimals: 7,
        rawAmount: '990000000',
      },
    ],
  });
  const options = {
    ...wallet,
    liveOnly: false,
    fetchImpl: async () =>
      Response.json({
        result: { results: [{ xdr: nativeToScVal(0n, { type: 'i128' }).toXdr('base64') }] },
      }),
  };
  const live = await resolveLiveCustomerBalances(options);
  expect(live.totalUsdCents).toBe(0);
  expect(live.balances).toEqual([]);
  const stranger = await resolveLiveCustomerBalances({
    ...options,
    scope: 'workspace',
    actorId: 'another',
  });
  expect(stranger.walletLinked).toBe(false);
  const disabled = await resolveLiveCustomerBalances({ ...options, liveRpc: false });
  expect(disabled.rpcErrors?.length).toBeGreaterThan(0);
  expect(disabled.balances).toEqual([]);
  expect(disabled.currencies).toEqual([]);
});

test('an old undeployed Arc placeholder cannot receive funds or prevent a live Stellar read', async () => {
  const input = await linkedWallet({ stellarAddress, arcAddress, arcDeployed: false });
  const requests: string[] = [];
  const result = await resolveLiveCustomerBalances({
    ...input,
    fetchImpl: async (_url, options) => {
      const { method } = JSON.parse(String(options?.body));
      requests.push(method);
      if (method !== 'simulateTransaction') throw Error('Arc access for a dormant address');
      return Response.json({
        result: { results: [{ xdr: nativeToScVal(41000000n, { type: 'i128' }).toXDR('base64') }] },
      });
    },
  });
  expect(requests).not.toContain('eth_call');
  expect(result.totalUsdCents).toBe(410);
  expect(result.arcExplorerUrl).toBeUndefined();
  expect(JSON.stringify(result)).not.toContain(arcAddress);
  expect(await input.store.getCustomerWalletByAddress(arcAddress, 'arc-mainnet')).toBeNull();
  expect((await input.store.getCustomerWallet(input.actorId))?.arcAddress).toBe(arcAddress);
});
