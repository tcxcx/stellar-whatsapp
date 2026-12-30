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
  expect(home).toContain('Not included: View-only account');
  const balances = show('balances', view);
  expect(balances).toContain('$100.00');
  expect(balances).toContain('View-only account Balance unavailable');

  const main = walletView({ unavailableAccounts: ['primary', 'secondary'] });
  expect(show('home', main)).toContain('Balance unavailable');
  for (const lang of ['en', 'es', 'pt', 'ar'] as const)
    expect(show('balances', main, lang)).not.toMatch(/No funds|no hay fondos|Sem saldo|لا يوجد/);

  const partial = walletView({ unavailableAccounts: ['secondary'] });
  expect(show('home', partial)).toContain('$0.00');
  expect(show('home', partial)).toContain('Not included: View-only account');
  expect(show('balances', partial)).toContain('View-only account Balance unavailable');
  expect(show('balances', walletView())).toContain('No funds yet');
});

test('money that Pasillo cannot send is shown apart and never as available', () => {
  const view = walletView({
    accounts: [
      { account: 'primary', currency: 'USD', availableCents: 10_000 },
      { account: 'secondary', currency: 'USD', availableCents: 1_250 },
      { account: 'secondary', currency: 'MXN', availableCents: 20_000 },
    ],
  });
  const home = show('home', view);
  expect(home).toContain('$100.00');
  expect(home).toContain('Not included: View-only account $12.50 USD MX$200.00 MXN');
  const [spendable, viewOnly] = show('balances', view).split('View-only account');
  expect(spendable).toContain('$100.00');
  expect(spendable).not.toContain('12.50');
  expect(viewOnly).toContain('$12.50');
  expect(viewOnly).toContain('200.00');
  expect(viewOnly).toContain('This money is yours. Pasillo cannot send or exchange it yet');
  expect(show('balances', view, 'es')).toContain('Cuenta de solo consulta');

  // Someone who looked at a currency and then changed all of it sees the total again.
  expect(show('home', view, 'en', {}, 'primary:EUR')).toContain('Wallet balance $100.00');
  expect(show('home', view, 'en', {}, 'primary:USD')).toContain('Available $100.00');
});

test('an empty wallet on the test network can ask for money to try, once', () => {
  const [offered, coming] = (['offered', 'coming'] as const).map((state) =>
    walletView({}, { capabilities: { testMoney: { amountCents: 2_500, state } } })
  );
  expect(show('home', offered!)).toContain('$25.00 USD Get test money To try Pasillo. It has no');
  expect(show('receive', offered!, 'es')).toContain('Recibir dinero de prueba');
  for (const screen of ['home', 'receive'] as const)
    expect(show(screen, coming!)).toContain('Your test money is on its way');

  const accounts = [{ account: 'primary' as const, currency: 'USD', availableCents: 100 }];
  const { testMoney } = offered!.capabilities;
  expect(show('home', walletView({ accounts }, { capabilities: { testMoney } }))).not.toContain(
    'test money'
  );
  expect(show('home', walletView())).not.toContain('test money');
});

test('looking at one currency never blocks an exchange that starts from another', () => {
  const pairs = [
    { fromCurrency: 'USD', toCurrency: 'EUR' },
    { fromCurrency: 'EUR', toCurrency: 'USD' },
  ];
  const view = walletView(
    { accounts: [{ account: 'primary', currency: 'EUR', availableCents: 1_698 }] },
    { capabilities: { swapPairs: pairs } }
  );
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
  expect(show('quote', view, 'en', { quote }, 'primary:USD')).toContain('Main account Available');
  expect(show('swap', view, 'en', {}, 'primary:EUR')).toContain('€16.98');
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

test('the receive screen says which money arrives before it shows the address', () => {
  const address = 'C' + 'A'.repeat(55);
  const real = walletView({}, { accounts: [{ network: 'stellar-mainnet', address }] });
  for (const lang of ['en', 'es', 'pt', 'ar'] as const) {
    const text = show('receive', real, lang);
    for (const choice of ['USDC', 'EURC', 'Stellar', 'Memo']) expect(text).toContain(choice);
    expect(text).not.toContain(address);
    expect(text).not.toMatch(/stellar-|\barc\b|testnet|mainnet/i);
  }
  const text = show('receive', real);
  expect(text).toContain('USDC for dollars, EURC for euros');
  expect(text).toContain(
    'Anything else does not reach your balance, and Pasillo cannot get it back.'
  );
  expect(text).toContain('I will choose Stellar');
  expect(text).not.toContain('test account');
  expect(show('receive', walletView())).toContain(
    'This is a test account. Never send real money to it, because it would be lost.'
  );
  expect(show('receive', walletView({}, { accounts: [] }))).not.toContain('USDC');
});
