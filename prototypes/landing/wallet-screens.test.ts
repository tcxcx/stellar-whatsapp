import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CashProvider } from '@stellar-whatsapp/intelligence';
import { webDependencies } from './export';

const { outputs } = await Bun.build({
  entrypoints: [join(import.meta.dir, 'testing/screens.tsx')],
  target: 'bun',
  define: { 'window.location.hash': '""' },
  plugins: [webDependencies],
});
const folder = await mkdtemp(join(tmpdir(), 'pasillo-screens-'));
const bundle = join(folder, 'screens.js');
await Bun.write(bundle, outputs[0]!);
const { markup, show, walletView } = (await import(bundle)) as typeof import('./testing/screens');
await rm(folder, { recursive: true });

const app = {
  tell() {
    throw Error('Rendering a screen cannot send a message to the phone');
  },
  listen() {
    throw Error('A static screen has no listener');
  },
};

test('the same wallet offers bill splitting on web and mobile, and only the app offers nearby payments', () => {
  const view = walletView();
  for (const screen of ['home', 'send', 'receive'] as const) {
    const mobile = show(screen, view, 'en', {}, null, app);
    expect(mobile).toContain('Hold two phones together');
    expect(mobile.includes('Split a bill')).toBe(screen === 'home');
    const web = show(screen, view);
    expect(web).not.toContain('Hold two phones together');
    expect(web.includes('Split a bill')).toBe(screen === 'home');
  }
  expect(show('home', view, 'es', {}, null, app)).toContain('Dividir cuenta');
});

const moneyGram: CashProvider = {
  id: 'moneygram',
  name: 'MoneyGram',
  currency: 'USD',
  modes: ['deposit'],
  requiresPasskey: true,
};

test('wallet actions that require a browser passkey open the same section in the same language', () => {
  const view = walletView(
    {},
    { capabilities: { merchantWebhooks: true, rampProviders: [moneyGram] } }
  );
  for (const screen of ['cash', 'webhooks'] as const) {
    for (const lang of ['en', 'es', 'pt', 'ar'] as const) {
      const mobile = markup(screen, view, lang, {}, null, app);
      expect(mobile).toContain(`href="/wallet/?lang=${lang}&amp;view=${screen}"`);
      expect(mobile).not.toContain('<form');
      expect(markup(screen, view, lang)).not.toContain('href="/wallet/');
    }
    expect(markup(screen, walletView(), 'en', {}, null, app)).not.toContain('href="/wallet/');
  }
  expect(markup('cash', view)).toContain('<form');
});

test('the app keeps other cash providers available without a passkey handoff', () => {
  const second: CashProvider = {
    id: 'second',
    name: 'Second provider',
    currency: 'EUR',
    modes: ['deposit'],
  };
  const cash = (...rampProviders: CashProvider[]) =>
    markup('cash', walletView({}, { capabilities: { rampProviders } }), 'en', {}, null, app);
  const external = cash(moneyGram, second);
  expect(external).toContain('Second provider');
  expect(external).toContain('Continue in browser');
  const embedded = cash(second, moneyGram);
  expect(embedded).toContain('<form');
  expect(embedded).not.toContain('Continue in browser');
});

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

test('a guest can review the itemized amount and only an unpaid request offers approval', () => {
  const split = {
    role: 'guest',
    state: 'requested',
    title: 'Lunch',
    currency: 'USD',
    totalCents: 2200,
    requestId: 'pr_lunch',
    host: { name: 'Sam', phoneEnding: '14' },
    items: [{ name: 'Soup', cents: 1000 }],
  };
  const screen = (state: string, requestId: string | null = split.requestId) =>
    show('billGuest', walletView(), 'en', {
      split: { ...split, requestId, seat: { state, shareCents: 1100 } },
    });
  const asked = screen('asked');
  for (const text of [
    'Lunch',
    'Soup',
    'Sam',
    'Tax, tips and adjustments',
    '11.00',
    'Review and approve',
  ])
    expect(asked).toContain(text);
  expect(screen('asked', null)).not.toContain('Review and approve');
  for (const state of ['submitted', 'paid', 'cash', 'stopped'])
    expect(screen(state)).not.toContain('Review and approve');
  expect(screen('cash')).toContain('Paid in cash');
  expect(screen('paid')).toContain('Split a bill');
});

test('security opens in-app account deletion and the delete screen shows factual blockers, external cleanup notice, and zero SLA promises', () => {
  const view = walletView({}, { verification: { status: 'not_started', url: null, expiresAt: null } });
  const securityHtml = markup('security', view, 'en');
  expect(securityHtml).toContain('Delete account');
  expect(securityHtml).toContain('href="/privacy?lang=en"');
  expect(securityHtml).toContain('href="/terms?lang=en"');
  expect(securityHtml).not.toContain('/data-deletion');

  const eligibleCheck = {
    ok: true as const,
    eligible: true,
    passkeyAvailable: true,
    blockers: [],
    retainedAccountingRows: 2,
    erasedRecordCount: 9,
    externalCleanupPending: { diditSessionCount: 1, posthogApplicable: true },
  };
  for (const lang of ['en', 'es', 'pt', 'ar'] as const) {
    const text = show('deleteAccount', view, lang, { initial: eligibleCheck });
    expect(text).not.toMatch(/USDC|EURC|XLM|Soroban|7\s*days|7\s*días|7\s*dias/i);
  }
  const eligibleText = show('deleteAccount', view, 'en', { initial: eligibleCheck });
  expect(eligibleText).toContain('2 completed accounting record(s) will stay without your identity.');
  expect(eligibleText).toContain(
    '1 identity check record(s) exist with the verification provider and are not deleted automatically here.'
  );
  expect(eligibleText).toContain('Continue with passkey');

  const blockedCheck = {
    ...eligibleCheck,
    eligible: false,
    blockers: [
      { code: 'BALANCE_REMAINING' as const, balances: ['12.30 USD', '5.00 USD (savings)'] },
      { code: 'PENDING_ACTIVITY' as const, count: 1, areas: ['link' as const] },
    ],
  };
  const blockedText = show('deleteAccount', view, 'en', { initial: blockedCheck });
  expect(blockedText).toContain('12.30 USD');
  expect(blockedText).toContain('5.00 USD (savings)');
  expect(blockedText).toContain('Move or spend your remaining balance');
  expect(blockedText).not.toContain('Continue with passkey');

  const mismatchText = show('deleteAccount', view, 'en', {
    initial: { ...eligibleCheck, passkeyAvailable: false },
  });
  expect(mismatchText).toContain('Your passkey is unavailable on this site.');
  expect(mismatchText).not.toContain('Continue with passkey');
});

test('tools and security open support, and the support screen renders FAQ, ticket states, and factual copy', () => {
  const view = walletView({}, { verification: { status: 'not_started', url: null, expiresAt: null } });
  expect(show('tools', view, 'en')).toContain('Help &amp; support');
  expect(show('security', view, 'en')).toContain('Help &amp; support');

  const readySnapshot = {
    ok: true as const,
    privacyEmail: 'tomas@bufi.tech',
    faq: [
      {
        id: 'sign-in',
        question: 'How do I sign in to Pasillo?',
        answer: 'Use the code sent to WhatsApp.',
      },
    ],
    ticket: {
      status: 'ready' as const,
      transcript: {
        business: { name: 'Pasillo', accent: '#0f766e' },
        messages: [
          {
            id: 'msg_1',
            role: 'customer' as const,
            text: 'Can someone check my receipt?',
            at: '2027-01-01T15:00:00.000Z',
          },
          {
            id: 'msg_2',
            role: 'agent' as const,
            text: 'Checking now.',
            at: '2027-01-01T15:02:00.000Z',
          },
        ],
        handoff: true,
        checking: false,
      },
    },
  };

  for (const lang of ['en', 'es', 'pt', 'ar'] as const) {
    const text = show('support', view, lang, { initial: readySnapshot });
    expect(text).not.toMatch(/USDC|EURC|XLM|Soroban|assigned\s+immediately|auto-assigned|7\s*days/i);
  }
  const readyHtml = markup('support', view, 'en', { initial: readySnapshot });
  expect(readyHtml).toContain('<form');
  expect(readyHtml).toContain('Can someone check my receipt?');
  expect(readyHtml).toContain('Checking now.');
  expect(readyHtml).toContain('This thread is waiting for a team member.');
  expect(readyHtml).toContain('How do I sign in to Pasillo?');
  expect(readyHtml).toContain('Privacy requests only');
  expect(readyHtml).toContain('not general support');
  expect(readyHtml).toContain('tomas@bufi.tech');
  expect(readyHtml).toContain('href="/support?lang=en"');

  const unconfiguredHtml = markup('support', view, 'en', {
    initial: { ...readySnapshot, ticket: { status: 'unconfigured' as const } },
  });
  expect(unconfiguredHtml).not.toContain('<form');
  expect(unconfiguredHtml).toContain('In-app support chat is not connected yet.');
  expect(unconfiguredHtml).not.toContain('Email tomas@bufi.tech for help');
  expect(unconfiguredHtml).toContain('Privacy requests only');
  expect(unconfiguredHtml).toContain('tomas@bufi.tech');

  const unavailableHtml = markup('support', view, 'en', {
    initial: {
      ...readySnapshot,
      ticket: { status: 'unavailable' as const, reason: 'upstream_error' as const },
    },
  });
  expect(unavailableHtml).toContain('Support chat is temporarily unavailable.');
  expect(unavailableHtml).not.toContain('or email tomas@bufi.tech');

  const rateLimitedHtml = markup('support', view, 'en', {
    initial: {
      ...readySnapshot,
      ticket: { status: 'unavailable' as const, reason: 'rate_limited' as const },
    },
  });
  expect(rateLimitedHtml).toContain('Too many messages sent.');
});
