import { reduceWalletInsights } from '@stellar-whatsapp/intelligence';
import type { ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Lang } from '../wallet/api';
import { Balances, Home, Receive } from '../wallet/dashboard';
import { labels } from '../wallet/i18n';
import { Exchange, Quote } from '../wallet/trade';
import { LocaleContext, WalletContext, type WalletState, type WalletView } from '../wallet/ui';

type BalanceContext = Pick<
  Parameters<typeof reduceWalletInsights>[0],
  'accounts' | 'unavailableAccounts'
>;

const screens = {
  home: Home,
  balances: Balances,
  receive: Receive,
  swap: Exchange,
  quote: Quote as ComponentType,
};
Object.assign(globalThis, {
  icon: () => '',
  flight: { mark: () => '' },
  walletArt: {},
  lessMotion: () => true,
});

export function walletView(
  { accounts = [], unavailableAccounts = [] }: BalanceContext = {},
  overrides: Partial<WalletView> & { capabilities?: Partial<WalletView['capabilities']> } = {}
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
    requests: [],
    approvals: [],
    alerts: [],
    permissions: [],
    profile: { phone: '15550100001', name: null, locale: null, avatarUrl: null },
    ...overrides,
    capabilities: {
      sendCurrencies: ['USD', 'EUR'],
      requestCurrencies: [],
      merchantCurrencies: [],
      swapPairs: [],
      rampProviders: [],
      vaults: [],
      alertPairs: [],
      ...overrides.capabilities,
    },
  } as unknown as WalletView;
}

export function show(
  name: keyof typeof screens,
  view: WalletView,
  lang: Lang = 'en',
  props: object = {},
  selected: string | null = null
) {
  const Screen = screens[name];
  const locale = { ...labels(lang), marks: (text: string) => text, contact: null, entries: {} };
  const state = { view, selected, busy: false } as unknown as WalletState;
  return renderToStaticMarkup(
    <LocaleContext.Provider value={locale}>
      <WalletContext.Provider value={state}>
        <Screen {...props} />
      </WalletContext.Provider>
    </LocaleContext.Provider>
  )
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
}
