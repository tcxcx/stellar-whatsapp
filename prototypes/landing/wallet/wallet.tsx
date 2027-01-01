import { BillScreen } from './bill-screen';
import { Webhooks } from './webhooks';
import { Permissions, PermissionDetails, NewPermission } from './permissions';
import { Reports } from './reports';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cashFocus, parseIncoming, toWalletUrl, WalletError, type WalletApi } from './api';
import type { PhoneApp } from './phone-app';
import { Balances, Home, Insights, Links, Receive } from './dashboard';
import { Activity, Receipt } from './history';
import {
  Approval,
  Approvals,
  ClaimStatus,
  Code,
  Compose,
  Contacts,
  IncomingPayment,
  NewContact,
} from './payments';
import { DeleteAccount, Limits, Savings, Security, Support, Tools } from './tools';
import {
  Cash,
  CashDetails,
  CashHistory,
  ChargeDetails,
  Exchange,
  Merchant,
  NewCharge,
  Quote,
} from './trade';
import {
  WalletContext,
  BrandText,
  Bird,
  Icon,
  Money,
  useLocale,
  type Screen,
  type Tab,
  type WalletState,
  type WalletView,
} from './ui';

const tabs = ['home', 'activity', 'merchant', 'cash', 'more'] as const;
const routes: Record<string, Screen['name']> = {
  split: 'splitBill',
  send: 'send',
  swap: 'swap',
  merchant: 'merchant',
  webhooks: 'webhooks',
  reports: 'reports',
  moneygram: 'cash',
  cash: 'cash',
  activity: 'activity',
  tools: 'more',
  more: 'more',
  contacts: 'contacts',
  balances: 'balances',
  request: 'request',
  approvals: 'approvals',
  permissions: 'permissions',
  limits: 'limits',
  security: 'security',
  'delete-account': 'deleteAccount',
  support: 'support',
  faq: 'support',
  help: 'support',
  links: 'links',
  savings: 'savings',
  charge: 'charge',
  weekly: 'weekly',
  spending: 'weekly',
  rate: 'rate',
  alerts: 'alerts',
  receive: 'addresses',
  addresses: 'addresses',
  code: 'code',
};
function initialScreen(intent: string, view: WalletView, returnId: string | null): Screen {
  const incoming = parseIncoming(location.hash);
  if (incoming) return { name: 'payment', incoming };
  const returning = performance
    .getEntriesByType('navigation')
    .some((entry) => entry instanceof PerformanceNavigationTiming && entry.type === 'back_forward');
  if (returnId && (intent === 'home' || returning) && view.approvals.some((v) => v.id === returnId))
    return { name: 'approval', id: returnId };
  return Object.hasOwn(routes, intent) ? ({ name: routes[intent] } as Screen) : { name: 'home' };
}
const topTab: Partial<Record<Screen['name'], Tab>> = {
  approval: 'activity',
  approvals: 'activity',
  receipt: 'activity',
  cashDetails: 'cash',
  cashHistory: 'cash',
  weekly: 'activity',
  rate: 'activity',
  links: 'activity',
  charge: 'merchant',
  webhooks: 'merchant',
  reports: 'merchant',
  chargeDetails: 'merchant',
  refund: 'merchant',
  security: 'more',
  deleteAccount: 'more',
  support: 'more',
  permissions: 'more',
  permission: 'more',
  newPermission: 'more',
  limits: 'more',
  savings: 'more',
  alerts: 'more',
  contacts: 'more',
  addContact: 'more',
  code: 'more',
};
function activeTab(screen: Screen): Tab {
  const name = screen.name;
  return tabs.find((tab) => name === tab) ?? topTab[name] ?? 'home';
}
function Panel({ screen }: { screen: Screen }) {
  switch (screen.name) {
    case 'home':
      return <Home />;
    case 'splitBill':
      return <BillScreen key={screen.id} id={screen.id} />;
    case 'balances':
      return <Balances />;
    case 'addresses':
      return <Receive />;
    case 'activity':
      return <Activity screen={screen} />;
    case 'receipt':
      return <Receipt id={screen.id} />;
    case 'weekly':
    case 'rate':
      return <Insights savings={screen.name === 'rate'} />;
    case 'send':
    case 'request':
      return <Compose request={screen.name === 'request'} initialPhone={screen.phone} />;
    case 'links':
      return <Links />;
    case 'code':
      return <Code />;
    case 'payment':
      return <IncomingPayment incoming={screen.incoming} />;
    case 'claimStatus':
      return <ClaimStatus id={screen.id} status={screen.status} />;
    case 'contacts':
      return <Contacts />;
    case 'addContact':
      return <NewContact />;
    case 'approval':
      return <Approval id={screen.id} />;
    case 'approvals':
      return <Approvals />;
    case 'webhooks':
      return <Webhooks />;
    case 'reports':
      return <Reports />;
    case 'merchant':
      return <Merchant key={screen.query?.search} screen={screen} />;
    case 'charge':
      return <NewCharge />;
    case 'chargeDetails':
      return <ChargeDetails id={screen.id} />;
    case 'refund':
      return <ChargeDetails id={screen.id} refund />;
    case 'swap':
    case 'alerts':
      return <Exchange alertMode={screen.name === 'alerts'} />;
    case 'quote':
      return <Quote quote={screen.quote} />;
    case 'cash':
      return <Cash />;
    case 'cashHistory':
      return <CashHistory screen={screen} />;
    case 'cashDetails':
      return <CashDetails id={screen.id} />;
    case 'more':
      return <Tools />;
    case 'security':
      return <Security />;
    case 'deleteAccount':
      return <DeleteAccount />;
    case 'support':
      return <Support />;
    case 'limits':
      return <Limits />;
    case 'permissions':
      return <Permissions />;
    case 'newPermission':
      return <NewPermission />;
    case 'permission':
      return <PermissionDetails id={screen.id} />;
    case 'savings':
      return <Savings />;
  }
}

function received(id: string) {
  try {
    return sessionStorage.getItem('pasillo.shown') === id;
  } catch {
    return false;
  }
}
function rememberedIntent() {
  try {
    return sessionStorage.getItem('pasillo.lastApproval');
  } catch {
    return null;
  }
}
export function remember(id?: string) {
  try {
    sessionStorage.removeItem('pasillo.shown');
    if (id) sessionStorage.setItem('pasillo.lastApproval', id);
    else sessionStorage.removeItem('pasillo.lastApproval');
  } catch {
    return;
  }
}
function clearPaymentUrl() {
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
}
function Celebration({
  close,
  item,
}: {
  close: () => void;
  item: WalletView['approvals'][number];
}) {
  const { t } = useLocale();
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => button.current?.focus({ preventScroll: true }), []);
  return (
    <div className="w-celebrate" role="status">
      <button ref={button} type="button" onClick={close} aria-label={t('continue')}>
        <Bird fly />
        <strong>{t(item.kind === 'claimable_link' ? 'funded' : 'sent')}</strong>
        <Money cents={item.amountCents} currency={item.currency} />
        <span>
          {t('continue')} <Icon name="next" />
        </span>
      </button>
    </div>
  );
}

type WalletProps = {
  app: PhoneApp | null;
  initial: string;
  view: WalletView;
  api: WalletApi;
  refresh: () => Promise<void>;
  reconnect: () => void;
  logout: () => void;
  logoutEverywhere: () => void;
  close: () => void;
  stale: boolean;
  disconnected: boolean;
};
export function Wallet({
  app,
  initial,
  view,
  api,
  refresh,
  reconnect,
  logout,
  logoutEverywhere,
  close,
  stale,
  disconnected,
}: WalletProps) {
  const { t, lang, auth, problem } = useLocale();
  const [previousId] = useState(rememberedIntent);
  const [stack, move] = useState<Screen[]>(() => {
    const id = initial === 'cash' && cashFocus(location.hash);
    return id
      ? [{ name: 'cash' }, { name: 'cashDetails', id }]
      : [initialScreen(initial, view, previousId)];
  });
  const screen = stack.at(-1)!;
  const [selected, setSelected] = useState<string | null>(null);
  const [message, alert] = useState('');
  const [busy, setBusy] = useState(false);
  const [celebrating, celebrate] = useState<string>();
  const pendingId = useRef(previousId);
  const submitted = useRef(new Set<string>());
  const canceled = useRef(false);
  const inFlight = useRef(false);
  const page = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const tabId = activeTab(screen);
  const title =
    screen.name === 'approval'
      ? t('review')
      : screen.name === 'receipt' ||
          screen.name === 'chargeDetails' ||
          screen.name === 'cashDetails'
        ? t('details')
        : screen.name === 'claimStatus'
          ? t('claim')
          : screen.name === 'payment'
            ? t(screen.incoming.kind === 'claimable_link' ? 'claim' : 'pay')
            : screen.name === 'quote'
              ? t('swap')
              : screen.name === 'addresses'
                ? t('receive')
                : t(screen.name);
  function tab(name: Tab) {
    if (!inFlight.current) {
      clearPaymentUrl();
      move([{ name }]);
    }
  }
  function go(next: Screen, replace = false) {
    if (next.name === 'claimStatus') {
      clearPaymentUrl();
      void refresh();
    }
    move((previous) => [...(replace ? previous.slice(0, -1) : previous), next]);
  }
  function back() {
    if (inFlight.current) return;
    if (screen.name === 'payment') clearPaymentUrl();
    move((previous) => (previous.length > 1 ? previous.slice(0, -1) : [{ name: 'home' }]));
  }
  useEffect(
    () => () => {
      canceled.current = true;
    },
    []
  );
  useLayoutEffect(() => {
    if (screen.name === 'cashDetails') clearPaymentUrl();
    alert('');
    page.current?.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [screen]);
  useEffect(() => {
    if (!message) return;
    page.current?.querySelector<HTMLElement>('[role=alert]')?.focus({ preventScroll: true });
  }, [message]);
  useEffect(() => {
    for (const row of view.approvals) {
      if (row.kind !== 'transfer' && row.kind !== 'claimable_link') continue;
      const isWaiting = row.status === 'submitted' || row.status === 'pending';
      // The app shows its own payments arriving, so the page keeps to the ones that began here.
      if (isWaiting && (!app || row.id === pendingId.current)) submitted.current.add(row.id);
      if (
        row.status === 'confirmed' &&
        (row.id === pendingId.current || submitted.current.has(row.id))
      ) {
        if (!received(row.id)) {
          celebrate(row.id);
          app?.tell({ type: 'arrived' });
        }
        submitted.current.delete(row.id);
      }
      if (row.status === 'reversed') celebrate((id) => (id === row.id ? undefined : id));
    }
    if (pendingId.current) {
      remember();
      pendingId.current = null;
    }
  }, [app, view.approvals]);

  const task = useCallback(
    async (run: () => Promise<void>) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setBusy(true);
      alert('');
      try {
        await run();
      } catch (error) {
        if (canceled.current) return;
        if (error instanceof WalletError) {
          alert(problem(error.code, error.status));
        } else alert(t('unknownResult'));
      } finally {
        if (!canceled.current) setBusy(false);
        inFlight.current = false;
      }
    },
    [problem, t]
  );
  const submit: WalletState['submit'] = (action, after, login, resetLogin) =>
    task(async () => {
      const result = await api.submit(action, login, resetLogin);
      if (canceled.current) return;
      const url = toWalletUrl(result.approvalUrl ?? result.url);
      if (result.approvalUrl || result.url) {
        if (!url) throw new WalletError('UNEXPECTED_RESPONSE');
        if (result.approvalUrl && result.intentId) remember(result.intentId);
        clearPaymentUrl();
        const target = new URL(url);
        if (result.approvalUrl) target.searchParams.set('lang', lang);
        if (app) app.tell({ type: 'open', url: target.href });
        else location.assign(target.href);
        return;
      }
      if (action.kind !== 'quote' && !result.cashLogin) await refresh();
      if (canceled.current) return;
      if (after) after(result);
      else if (result.intentId) go({ name: 'approval', id: result.intentId }, true);
      else if (action.kind === 'cancel_charge')
        move((previous) =>
          previous.at(-2)?.name === 'merchant' ? previous.slice(0, -1) : [{ name: 'merchant' }]
        );
      else if (action.kind === 'cancel_approval') go({ name: 'approvals' }, true);
    });

  const value = {
    app,
    view,
    api,
    submit,
    screen,
    selected,
    setSelected,
    go,
    tab,
    back,
    busy,
    task,
    logout,
    logoutEverywhere,
    alert,
    remember,
  };
  const completed = view.approvals.find((a) => a.id === celebrating && a.status === 'confirmed');
  const nested = screen.name !== tabId;
  const finish = (id: string) => {
    celebrate(undefined);
    if (!busy) go({ name: 'approval', id }, true);
  };
  useEffect(() =>
    app?.listen((message) => {
      if (message !== 'back') return;
      if (completed) finish(completed.id);
      else if (stack.length > 1 || screen.name !== 'home') back();
      else app.tell({ type: 'exit' });
    })
  );
  return (
    <WalletContext.Provider value={value}>
      <div className="w-frame" data-screen={screen.name} inert={!!completed}>
        <header className="w-top">
          {nested ? (
            <button type="button" aria-label={t('back')} disabled={busy} onClick={back}>
              <Icon name="back" />
            </button>
          ) : (
            <button type="button" aria-label={t('refresh')} disabled={busy} onClick={reconnect}>
              <Icon name="reset" />
            </button>
          )}
          <h2 id="account-title" ref={heading} tabIndex={-1}>
            {screen.name === 'home' ? (
              <>
                <Bird />
                Pasillo
              </>
            ) : (
              title
            )}
          </h2>
          {app ? (
            <span className="w-corner" />
          ) : (
            <button type="button" onClick={close} aria-label={auth.close}>
              <Icon name="close" />
            </button>
          )}
        </header>
        {(disconnected || stale) && (
          <button className="w-notice" type="button" onClick={reconnect}>
            {t(stale ? 'refreshFailed' : 'updatesPaused')} <u>{auth.retry}</u>
          </button>
        )}
        <div ref={page} className="w-scroll" aria-busy={busy}>
          <div className="w-page" key={screen.name}>
            <Panel screen={screen} />
          </div>
          {message && (
            <button role="alert" type="button" className="w-error" onClick={() => alert('')}>
              <BrandText text={message} /> <Icon name="close" />
            </button>
          )}
        </div>
        <nav className="w-tabs" aria-label={t('menu')}>
          {tabs.map((name) => (
            <button
              key={name}
              type="button"
              disabled={busy}
              onClick={() => tab(name)}
              aria-current={tabId === name ? 'page' : undefined}
            >
              <Icon name={name === 'cash' ? 'moneygram' : name === 'more' ? 'tools' : name} />
              <span>{t(name)}</span>
            </button>
          ))}
        </nav>
      </div>
      {completed && <Celebration item={completed} close={() => finish(completed.id)} />}
    </WalletContext.Provider>
  );
}
