import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webDependencies } from './export';

const { outputs } = await Bun.build({
  entrypoints: [join(import.meta.dir, 'testing/screens.tsx')],
  target: 'bun',
  plugins: [webDependencies],
});
const folder = await mkdtemp(join(tmpdir(), 'pasillo-screens-'));
const bundle = join(folder, 'screens.js');
await Bun.write(bundle, outputs[0]!);
const { show, walletView } = (await import(bundle)) as typeof import('./testing/screens');
await rm(folder, { recursive: true });

test('the wallet shows the money it can read and names the account it cannot', () => {
  const view = walletView({
    accounts: [{ account: 'primary', currency: 'USD', availableCents: 10_000 }],
    unavailableAccounts: ['secondary'],
  });
  const home = show('home', view);
  expect(home).toContain('$100.00');
  expect(home).toContain('Not included: Currency account');
  const balances = show('balances', view);
  expect(balances).toContain('$100.00');
  expect(balances).toContain('Currency account Unavailable');

  const main = walletView({ unavailableAccounts: ['primary', 'secondary'] });
  expect(show('home', main)).toContain('Balance unavailable');
  for (const lang of ['en', 'es', 'pt', 'ar'] as const)
    expect(show('balances', main, lang)).not.toMatch(/No funds|no hay fondos|Sem saldo|لا يوجد/);

  const partial = walletView({ unavailableAccounts: ['secondary'] });
  expect(show('home', partial)).toContain('Wallet balance Balance unavailable');
  expect(show('balances', partial)).not.toContain('No funds yet');
  expect(show('balances', walletView())).toContain('No funds yet');
});

test('an exchange names currencies and amounts and never what carries them', () => {
  const view = walletView(
    {
      accounts: [
        { account: 'primary', currency: 'USD', availableCents: 5_000 },
        { account: 'primary', currency: 'EUR', availableCents: 1_698 },
      ],
    },
    {
      capabilities: {
        swapPairs: [
          { fromCurrency: 'USD', toCurrency: 'EUR' },
          { fromCurrency: 'EUR', toCurrency: 'USD' },
        ],
      },
    }
  );
  expect(show('home', view)).toContain('Convert');
  const quote = {
    quoteId: 'wq_1',
    fromCurrency: 'EUR',
    toCurrency: 'USD',
    amountCents: 1_698,
    receiveCents: 1_995,
    minimumReceiveCents: 1_985,
    feeCents: 2,
    rate: '1.17647',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  for (const lang of ['en', 'es', 'pt', 'ar'] as const) {
    const form = show('swap', view, lang);
    const review = show('quote', view, lang, { quote });
    for (const text of [form, review])
      expect(text).not.toMatch(/USDC|EURC|Circle|Stellar|\bArc\b|issuer|emisor|emissor/i);
  }
  const review = show('quote', view, 'en', { quote });
  for (const amount of [
    'You receive $19.95 USD',
    'You send €16.98 EUR',
    '$19.85 USD',
    '1 EUR = 1.17647 USD',
    'Fee €0.02 EUR',
    'Main account Available €16.98',
  ])
    expect(review).toContain(amount);

  const closed = walletView();
  expect(show('home', closed)).not.toContain('Convert');
  expect(show('swap', closed)).toContain('This option is currently unavailable for your wallet.');
});
