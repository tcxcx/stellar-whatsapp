import { expect, test } from 'bun:test';
import { liveFxRates } from './prices';

const now = () => new Date('2026-12-20T01:00:00Z');
const query = { fromCurrency: 'MXN', toCurrency: 'USD', amountMajor: '120.00' };
const quote = {
  chainId: 5042,
  settlementNetwork: 'arc-mainnet',
  providerId: 'arc-dex',
  fromAsset: 'WMXN',
  toAsset: 'USDC',
  fromAmount: '120',
  toAmount: '6',
  rate: '0.05',
  expiresAt: '2026-12-20T01:01:00Z',
};

test('read-only wallet valuation resolves the live network registry and accepts only its unexpired quotes', async () => {
  const requests: Record<string, unknown>[] = [];
  let current: Record<string, unknown> = quote;
  const read = liveFxRates(
    'stellar-mainnet',
    async (body) => {
      requests.push(body);
      return Response.json({ ok: true, quote: current });
    },
    now
  );
  expect(await read(query)).toBe(0.05);
  for (const patch of [
    { fromAsset: 'MXNB' },
    { toAsset: 'EURC' },
    { chainId: 5042002 },
    { settlementNetwork: 'arc-testnet' },
    { expiresAt: now().toISOString() },
    { fromAmount: '119.99' },
    { toAmount: '0' },
    { toAmount: '7' },
    { rate: '1.2oops' },
    { rate: '0' },
    { rate: '1e3' },
    { rate: '0.0000001' },
    { providerId: 'unavailable' },
  ]) {
    current = { ...quote, ...patch };
    expect(await read(query)).toBeUndefined();
  }
  expect(requests[0]).toEqual({
    fromAsset: 'WMXN',
    toAsset: 'USDC',
    fromAmount: '120.00',
    chainId: 5042,
    preferStellarNative: false,
  });
  for (const [code, symbol] of [
    ['BRL', 'WBRL'],
    ['ARS', 'WARS'],
    ['COP', 'WCOP'],
    ['PEN', 'WPEN'],
    ['CLP', 'WCLP'],
    ['UYU', 'WUYU'],
  ] as const) {
    current = { ...quote, fromAsset: symbol };
    expect(await read({ ...query, fromCurrency: code })).toBe(0.05);
    expect(requests.at(-1)?.fromAsset).toBe(symbol);
  }
  current = { ...quote, fromAsset: 'EURAU' };
  const fromAddress = '0x' + '73'.repeat(20);
  expect(await read({ ...query, fromCurrency: 'EUR', fromAsset: 'EURAU', fromAddress })).toBe(0.05);
  expect(requests.at(-1)?.fromAddress).toBe(fromAddress);
  expect(requests.at(-1)?.fromAsset).toBe('EURAU');
  const count = requests.length;
  expect(await read({ ...query, fromCurrency: 'EUR', fromAsset: 'WMXN' })).toBeUndefined();
  expect(await read({ ...query, fromCurrency: 'XYZ' })).toBeUndefined();
  expect(await read({ ...query, amountMajor: '-1.00' })).toBeUndefined();
  expect(requests).toHaveLength(count);
});

test('native fallback is scoped to the requested network, amounts and pair', async () => {
  let destinationAsset = 'USDC';
  let destinationAmount = '132';
  const read = liveFxRates(
    'stellar-testnet',
    async () =>
      Response.json({
        ok: true,
        providerId: 'stellar-native-dex',
        stellarNativePath: {
          ok: true,
          network: 'stellar-testnet',
          sourceAsset: 'EURC',
          destinationAsset,
          sourceAmount: '120',
          destinationAmount,
          effectiveRate: '1.1000000',
        },
      }),
    now
  );
  expect(await read({ ...query, fromCurrency: 'EUR' })).toBe(1.1);
  destinationAmount = '90';
  expect(await read({ ...query, fromCurrency: 'EUR' })).toBeUndefined();
  destinationAmount = '132';
  destinationAsset = 'EURC';
  expect(await read({ ...query, fromCurrency: 'EUR' })).toBeUndefined();
});
