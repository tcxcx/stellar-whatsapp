import { reduceWalletInsights } from '@stellar-whatsapp/intelligence';
import type { ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Lang } from '../wallet/api';
import { BillHost } from '../wallet/bill-host';
import { BillDraft } from '../wallet/bill-draft';
import { BillGuest } from '../wallet/bill-screen';
import { Balances, Home, Receive } from '../wallet/dashboard';
import { labels } from '../wallet/i18n';
import { Compose } from '../wallet/payments';
import { DeleteAccount, Security, Support, Tools } from '../wallet/tools';
import { Cash, Exchange, Quote } from '../wallet/trade';
import { LocaleContext, WalletContext, type WalletState, type WalletView } from '../wallet/ui';
import { Webhooks } from '../wallet/webhooks';

type BalanceContext = Pick<
  Parameters<typeof reduceWalletInsights>[0],
  'accounts' | 'unavailableAccounts'
>;

const screens = {
  home: Home,
  billHost: BillHost as ComponentType,
  billGuest: BillGuest as ComponentType,
  billDraft: BillDraft as ComponentType,
  balances: Balances,
  send: Compose,
  receive: Receive,
  cash: Cash,
  webhooks: Webhooks,
  swap: Exchange,
  quote: Quote as ComponentType,
  tools: Tools,
  security: Security,
  deleteAccount: DeleteAccount as ComponentType,
  support: Support as ComponentType,
};
Object.assign(globalThis, {
  icon: () => '',
  flight: { mark: () => '' },
  walletArt: {},
  lessMotion: () => true,
  location: { origin: 'https://wallet.example', hash: '' },
});

export function walletView(
  { accounts = [], unavailableAccounts = [] }: BalanceContext = {},
  overrides: Partial<Omit<WalletView, 'capabilities'>> & {
    capabilities?: Partial<WalletView['capabilities']>;
  } = {}
): WalletView {
  const currencies = accounts.filter((row) => row.account === 'primary');
  const held = (currency: string) =>
    currencies.find((row) => row.currency === currency)?.availableCents ?? 0;
  const insights = reduceWalletInsights({
    walletLinked: true,
    accounts,
    unavailableAccounts,
    currencies,
    liquidUsdCents: held('USD'),
    liquidEurCents: held('EUR'),
    yieldPositions: [],
    events: [],
    anchorAtMs: Date.now(),
  });
  return {
    insights,
    balances: unavailableAccounts.includes('primary') ? null : [],
    accounts: [{ network: 'stellar-testnet', address: 'C' + 'A'.repeat(55) }],
    activity: [],
    cash: [],
    contacts: [],
    requests: [],
    approvals: [],
    alerts: [],
    permissions: [],
    profile: { phone: '15550100001', name: null, locale: null, avatarUrl: null },
    ...overrides,
    capabilities: {
      sendCurrencies: ['USD', 'EUR'],
      requestCurrencies: [],
      claimCurrencies: [],
      merchantCurrencies: [],
      swapPairs: [],
      rampProviders: [],
      vaults: [],
      alertPairs: [],
      ...overrides.capabilities,
    },
  } as unknown as WalletView;
}

export function markup(
  name: keyof typeof screens,
  view: WalletView,
  lang: Lang = 'en',
  props: object = {},
  selected: string | null = null,
  app: WalletState['app'] = null
) {
  const Screen = screens[name];
  const locale = { ...labels(lang), marks: (text: string) => text, contact: null, entries: {} };
  const state = { app, view, selected, busy: false } as unknown as WalletState;
  return renderToStaticMarkup(
    <LocaleContext.Provider value={locale}>
      <WalletContext.Provider value={state}>
        <Screen {...props} />
      </WalletContext.Provider>
    </LocaleContext.Provider>
  );
}

export function show(...args: Parameters<typeof markup>) {
  return markup(...args)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
}
