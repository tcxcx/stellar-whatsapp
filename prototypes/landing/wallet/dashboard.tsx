import { useMemo, useState } from 'react';
import { UiSpecRenderer } from '@stellar-whatsapp/ui/json-render';
import { isolateLtr } from '../../../packages/i18n/src/locales';
import { toWalletUrl } from './api';
import {
  useLocale,
  useWallet,
  useExpired,
  Action,
  Banknote,
  Blank,
  Chat,
  Copy,
  Flag,
  Group,
  Icon,
  Metrics,
  Money,
  Row,
  ReceiptDelivery,
  Share,
  Status,
  money,
  when,
  useWalletPage,
  PageControls,
  type Screen,
  type WalletActivity,
  type WalletView,
} from './ui';

type Account = WalletView['insights']['balanceContext']['accounts'][number];
export const rowId = (row: Account) => row.account + ':' + row.currency;
export const isMain = (row: Account) => row.account === 'primary';
const isTest = ({ network }: WalletView['accounts'][number]) => /test|sandbox/i.test(network);
export const actionable = (vote: WalletView['approvals'][number]) =>
  vote.status === 'pending' && Date.parse(vote.expiresAt) > Date.now();

function DotMatrix({ savings = false }: { savings?: boolean }) {
  const { view } = useWallet();
  const { days, savingsLitDots } = view.insights.current7d;
  return (
    <span aria-hidden="true" className="w-matrix" dir="ltr">
      {Array.from({ length: 35 }, (_, index) => {
        const x = index % 7,
          y = 4 - Math.floor(index / 7),
          slot = days[x];
        const lit = savings
          ? (y === 4 ? 28 + x : x * 4 + y) < savingsLitDots
          : slot && slot.dotHeight > y && slot.isPeak;
        return (
          <i
            key={index}
            className={lit ? 'lit' : savings || (slot && slot.dotHeight > y) ? 'dot' : 'dim'}
          />
        );
      })}
    </span>
  );
}

export function Home() {
  const { view, selected, go, tab } = useWallet();
  const { lang, t, auth } = useLocale();
  const { insights, accounts, capabilities, approvals } = view;
  const { balanceContext, current7d } = insights;
  const [privateMode, privacy] = useState(false);
  const wallet = balanceContext.accounts.find((row) => rowId(row) === selected);
  const byCurrency =
    !wallet && balanceContext.totalNetWorthUsdCents === null ? balanceContext.totalsByCurrency : [];
  const amount =
    wallet?.availableCents ?? byCurrency[0]?.totalCents ?? balanceContext.totalNetWorthUsdCents;
  const target = wallet?.currency ?? byCurrency[0]?.currency ?? 'USD';
  const amountText = privateMode
    ? '••••••'
    : amount == null
      ? t('unavailable')
      : money(lang, amount, target);
  const rate = current7d.savingsRateBps;
  const pending = approvals.filter(actionable);
  const test = accounts.some(isTest);
  const delta = (bps: number | null, unit: string) => {
    if (bps == null || privateMode) return t('week');
    return (
      new Intl.NumberFormat(lang + '-u-nu-latn', {
        signDisplay: 'exceptZero',
        maximumFractionDigits: 1,
      }).format(bps / 100) +
      unit +
      ' · ' +
      t('week')
    );
  };
  const open = () => go({ name: 'balances' });
  const viewOnly = balanceContext.accounts
    .filter((row) => !isMain(row))
    .map((row) =>
      isolateLtr(money(lang, row.availableCents, row.currency) + ' ' + row.currency, lang)
    );
  const missing = [
    ...balanceContext.unavailableAccounts.map((name) => t(name)),
    ...(viewOnly.length ? [[t('secondary'), ...(privateMode ? [] : viewOnly)].join(' ')] : []),
    ...balanceContext.unavailableSavings,
  ];
  const primary = capabilities.sendCurrencies.length > 0;
  const secondary = capabilities.requestCurrencies.length ? 'request' : 'contacts';
  return (
    <div className="w-home">
      <button type="button" className="glass w-account" onClick={open}>
        <span className="w-coin">
          {wallet ? <Flag currency={target} /> : <Icon name="wallet" />}
        </span>
        <span>
          {wallet ? (
            <>
              {t(wallet.account)} · <bdi>{target}</bdi>
            </>
          ) : (
            t('account')
          )}
          <small dir="ltr">
            •••• {view.profile.phone.slice(-4)}
            {test ? ' · ' + auth.test : ''}
          </small>
        </span>
        <span className="w-expand">
          <Icon name="down" />
        </span>
      </button>
      <section className="glass w-balance">
        <div>
          <button type="button" onClick={open}>
            {t(wallet ? 'available' : byCurrency.length ? 'byCurrency' : 'balance')}
          </button>
          <button
            aria-label={t(privateMode ? 'show' : 'hide')}
            onClick={() => privacy(!privateMode)}
          >
            <svg
              viewBox="0 0 24 24"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              width="20"
            >
              <path d="M2 12Q12 -2 22 12Q12 26 2 12Z" />
              <circle cx="12" cy="12" r="3" />
              {privateMode && <path d="M3 3L21 21" />}
            </svg>
          </button>
        </div>
        <button
          className={'w-number' + (amount == null ? ' empty' : '')}
          type="button"
          onClick={open}
        >
          <bdi
            dir={amount == null ? 'auto' : 'ltr'}
            style={
              amount == null ? {} : { fontSize: Math.min(12.2, 148 / amountText.length) + 'cqw' }
            }
          >
            {amountText}
          </bdi>
        </button>
        <div>
          {pending.length ? (
            <button type="button" className="w-await" onClick={() => go({ name: 'approvals' })}>
              <i />
              {t('approvals')} · {pending.length}
            </button>
          ) : (
            <button type="button" onClick={() => tab('activity')}>
              {t('activity')} <Icon name="next" />
            </button>
          )}
          {amount !== null && (
            <button type="button" onClick={open}>
              {!wallet &&
              !byCurrency.length &&
              balanceContext.currencies.some(
                (row) => row.currency !== 'USD' && row.availableCents > 0
              )
                ? t('estimated')
                : ''}{' '}
              <bdi>{target}</bdi>
              <Flag currency={target} />
              {byCurrency.length > 1 && <bdi>+{byCurrency.length - 1}</bdi>}
            </button>
          )}
        </div>
      </section>
      <div className="w-actions">
        <button type="button" className="glass" onClick={() => go({ name: 'addresses' })}>
          {t('receive')} <Icon name="plus" />
        </button>
        <button
          type="button"
          className="glass"
          onClick={() => go({ name: primary ? 'send' : secondary })}
        >
          {t(primary ? 'send' : secondary)} <Icon name="forward" />
        </button>
        <button
          type="button"
          className="glass"
          onClick={() => go({ name: capabilities.swapPairs.length ? 'swap' : 'links' })}
        >
          {t(capabilities.swapPairs.length ? 'swap' : 'links')}{' '}
          <Icon name={capabilities.swapPairs.length ? 'exchange' : 'next'} />
        </button>
      </div>
      <div className="w-insights">
        <button type="button" className="glass" onClick={() => go({ name: 'weekly' })}>
          <bdi dir="ltr">{privateMode ? '••••' : money(lang, current7d.netSpendingUsdCents)}</bdi>
          {t('weekly')}
          <DotMatrix />
          <small>{delta(current7d.spendingChangeBps, '%')}</small>
        </button>
        <button type="button" className="glass" onClick={() => go({ name: 'rate' })}>
          <bdi dir="ltr">
            {privateMode
              ? '••••'
              : rate == null
                ? '···'
                : new Intl.NumberFormat(lang + '-u-nu-latn', {
                    style: 'percent',
                    maximumFractionDigits: 1,
                  }).format(rate / 10000)}
          </bdi>
          {t('rate')}
          <DotMatrix savings />
          <small>
            {rate == null && !privateMode
              ? t('missingRate')
              : delta(current7d.savingsRateDeltaBps, t('points'))}
          </small>
        </button>
      </div>
      {missing.length > 0 && (
        <p role="status">
          {t('notIncluded')}: {missing.join(', ')}
        </p>
      )}
      {insights.fxNormalization.status !== 'complete' && (
        <p>
          {t('partial')} <bdi>{insights.fxNormalization.unquotedCurrencies.join(', ')}</bdi>
        </p>
      )}
    </div>
  );
}

export function Balances() {
  const { view, back, setSelected, selected, go } = useWallet();
  const { lang, t } = useLocale();
  const choose = (id: string | null) => {
    setSelected(id);
    back();
  };
  const names = new Intl.DisplayNames(lang, { type: 'currency' });
  const {
    totalNetWorthUsdCents: total,
    totalsByCurrency,
    accounts,
    savingsVaultsUsdCents: savings,
    unavailableAccounts,
  } = view.insights.balanceContext;
  const native = total === null && totalsByCurrency.length > 0;
  const own = accounts.filter(isMain);
  const others = accounts.filter((row) => !isMain(row));
  const mainUnread = view.balances === null;
  const othersUnread = unavailableAccounts.includes('secondary');
  const describe = (row: (typeof accounts)[number]) => ({
    title: /^[A-Z]{3}$/.test(row.currency) ? names.of(row.currency) : row.currency,
    side: (
      <>
        <Money cents={row.availableCents} currency={row.currency} />
        <Flag currency={row.currency} />
      </>
    ),
  });
  return (
    <>
      <Group>
        <Row
          title={t('account')}
          selected={!selected}
          open={() => choose(null)}
          detail={t(native ? 'byCurrency' : 'balance')}
          side={total !== null ? <Money cents={total} /> : native ? null : t('unavailable')}
        />
      </Group>
      {native && (
        <Group title={t('byCurrency')}>
          {totalsByCurrency.map(({ currency, totalCents }) => (
            <Row
              key={currency}
              title={currency}
              side={<Money cents={totalCents} currency={currency} code={false} />}
            />
          ))}
        </Group>
      )}
      {own.length || mainUnread ? (
        <Group title={t('available')}>
          {own.map((row) => (
            <Row
              key={rowId(row)}
              {...describe(row)}
              detail={t(row.account)}
              selected={selected === rowId(row)}
              open={() => choose(rowId(row))}
            />
          ))}
          {mainUnread && <Row title={t('primary')} side={t('unavailableStatus')} />}
        </Group>
      ) : (
        <Blank>{t('noBalances')}</Blank>
      )}
      {(others.length > 0 || othersUnread) && (
        <Group title={t('secondary')}>
          {others.map((row) => (
            <Row key={rowId(row)} {...describe(row)} />
          ))}
          {othersUnread && <Row title={t('unavailable')} />}
          <p className="w-inset">{t('viewOnly')}</p>
        </Group>
      )}
      {savings !== 0 && (
        <Group>
          <Row
            title={t('locked')}
            open={() => go({ name: 'rate' })}
            side={savings === null ? t('unavailable') : <Money cents={savings} />}
          />
        </Group>
      )}
      <Action onClick={() => go({ name: 'addresses' })}>
        {t('receive')} <Icon name="plus" />
      </Action>
    </>
  );
}
export function Receive() {
  const { t } = useLocale();
  const { view, go, tab } = useWallet();
  const { requestCurrencies, rampProviders, merchantCurrencies } = view.capabilities;
  const [confirmed, confirm] = useState(false);
  const account = view.accounts[0];
  return (
    <>
      <Group>
        {!!requestCurrencies.length && (
          <Row
            open={() => go({ name: 'request' })}
            title={t('requestPay')}
            leading={<Icon name="chat" />}
          />
        )}
        {!!merchantCurrencies.length && (
          <Row
            open={() => go({ name: 'charge' })}
            title={t('charge')}
            leading={<Icon name="merchant" />}
          />
        )}
        {rampProviders.some((p) => p.modes.includes('deposit')) && (
          <Row open={() => tab('cash')} title={t('cashIn')} leading={<Icon name="moneygram" />} />
        )}
      </Group>
      {account && (
        <Group title={t('addresses')}>
          <p className="w-inset">{t('receiveHow')}</p>
          <Row title={t('receiveTokens')} detail={t('receiveMoney')} />
          <Row title="Stellar" detail={t('receiveNetwork')} />
          <Row title={t('receiveMemo')} detail="Memo" />
          <p className="w-inset w-caution">{t('receiveOnly')}</p>
          {isTest(account) && <p className="w-inset w-caution">{t('receiveTest')}</p>}
          <div className="w-address">
            {confirmed ? (
              <>
                <bdi dir="ltr">{account.address}</bdi>
                <Copy value={account.address} label={t('copyAddress')} autoFocus />
              </>
            ) : (
              <Action onClick={() => confirm(true)}>{t('receiveConfirm')}</Action>
            )}
          </div>
          {confirmed && <p className="w-inset">{t('addressRefused')}</p>}
        </Group>
      )}
      <Chat />
    </>
  );
}

export function Insights({ savings }: { savings: boolean }) {
  const { view, go } = useWallet();
  const { lang, t, description } = useLocale();
  const { current7d, topCategories7d, weeks28d, balanceContext } = view.insights;
  const m = (n: number) => money(lang, n);
  const pct = (n: number | null) =>
    n == null
      ? t('missingRate')
      : new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 }).format(
          n / 10000
        );
  return (
    <>
      {savings &&
        (!!balanceContext.yieldPositions.length || !!balanceContext.unavailableSavings.length) && (
          <Group title={t('savings')}>
            {balanceContext.yieldPositions.map((position) => (
              <Row
                key={position.id ?? position.vaultAddress}
                title={position.displayName ?? t('vault')}
                side={<Money cents={position.usdEquivalentCents} />}
              />
            ))}
            {balanceContext.unavailableSavings.map((name) => (
              <Row key={name} title={name} side={t('unavailable')} />
            ))}
          </Group>
        )}
      {savings && view.capabilities.vaults.length > 0 && (
        <Action onClick={() => go({ name: 'savings' })}>
          {t('savings')} <Icon name="savings" />
        </Action>
      )}
      {view.insightsSpec ? (
        <div className="w-summary">
          <UiSpecRenderer locale={lang} spec={view.insightsSpec} />
        </div>
      ) : (
        <Metrics
          items={
            savings
              ? [
                  [t('rate'), pct(current7d.savingsRateBps)],
                  [t('income'), m(current7d.incomeUsdCents)],
                  [t('saved'), m(current7d.netSavedUsdCents)],
                  [
                    t('locked'),
                    balanceContext.savingsVaultsUsdCents === null
                      ? t('unavailable')
                      : m(balanceContext.savingsVaultsUsdCents),
                  ],
                ]
              : [
                  [t('weekly'), m(current7d.netSpendingUsdCents)],
                  [t('refunds'), m(current7d.refundInflowUsdCents)],
                ]
          }
        />
      )}
      {!savings && (
        <Group title={t('daily')}>
          {current7d.days.map((day) => (
            <Row
              key={day.dayIso}
              title={when(lang, day.dayIso, true)}
              side={<Money cents={day.netSpendingUsdCents} />}
            />
          ))}
        </Group>
      )}
      {!view.insightsSpec && !savings && topCategories7d.length > 0 && (
        <Group title={t('breakdown')}>
          {topCategories7d.map((row) => (
            <Row
              key={row.category}
              title={description(row.category, 'payment')}
              side={<Money cents={row.netSpendingUsdCents} />}
            />
          ))}
        </Group>
      )}
      {!view.insightsSpec && (
        <Group title={t('history')}>
          {weeks28d.map((row) => (
            <Row
              key={row.weekIndex}
              title={when(lang, row.startDayIso, true)}
              side={savings ? pct(row.savingsRateBps) : <Money cents={row.netSpendingUsdCents} />}
            />
          ))}
        </Group>
      )}
    </>
  );
}

function activityItem(item: WalletActivity) {
  if (item.kind === 'link_hold' || item.kind === 'link_return')
    return {
      description: item.kind,
      icon: item.kind === 'link_hold' ? ('timer' as const) : ('reset' as const),
    };
  return {
    description: item.category,
    icon:
      item.direction === 'inflow'
        ? ('withdraw' as const)
        : item.direction === 'outflow'
          ? ('send' as const)
          : ('swap' as const),
  };
}
export function Activity({ screen }: { screen: Extract<Screen, { name: 'activity' }> }) {
  const { view, api, go } = useWallet();
  const { t, description, lang } = useLocale();
  const { direction, pages } = screen;
  const cursor = pages?.at(-1);
  const query = useMemo(
    () => (cursor || direction ? { cursor, direction } : undefined),
    [cursor, direction]
  );
  const { page, feedback, refreshing } = useWalletPage(api.page, query);
  const current = query ? page : view;
  const entries = current?.activity ?? [];
  const filter = direction === 'inflow' ? 'in' : direction === 'outflow' ? 'out' : 'all';
  const pending = view.approvals.filter((a) => actionable(a) || a.status === 'submitted');
  return (
    <>
      <Group>
        <Row
          open={() => go({ name: 'approvals' })}
          title={t('approvals')}
          leading={<Icon name="shield" />}
          side={pending.length || null}
        />
        <Row open={() => go({ name: 'links' })} title={t('links')} leading={<Icon name="chat" />} />
      </Group>
      <div className="w-segment">
        {(['all', 'in', 'out'] as const).map((id) => (
          <button
            type="button"
            key={id}
            aria-pressed={filter === id}
            onClick={() => {
              if (filter !== id)
                go(
                  {
                    name: 'activity',
                    direction: id === 'in' ? 'inflow' : id === 'out' ? 'outflow' : undefined,
                  },
                  true
                );
            }}
          >
            {t(id)}
          </button>
        ))}
      </div>
      {feedback ??
        (entries.length ? (
          <Group>
            {entries.map((entry) => (
              <Row
                key={entry.id}
                open={() => go({ name: 'receipt', id: entry.id })}
                title={
                  <bdi>
                    {entry.label || description(activityItem(entry).description, 'payment')}
                  </bdi>
                }
                detail={when(lang, entry.occurredAtMs)}
                leading={<Icon name={activityItem(entry).icon} />}
                side={
                  entry.reversed ? (
                    <Status value="reversed" />
                  ) : (
                    <Money
                      cents={entry.amountCents}
                      currency={entry.currency}
                      negative={entry.direction === 'outflow'}
                    />
                  )
                }
              />
            ))}
          </Group>
        ) : (
          <Blank>{t('noActivity')}</Blank>
        ))}
      <PageControls
        pages={pages}
        next={current?.nextCursor}
        disabled={refreshing}
        change={(pages) => go({ name: 'activity', pages, direction }, true)}
      />
    </>
  );
}

export function Receipt({ id }: { id: string }) {
  const { view, api, tab } = useWallet();
  const { t, description, lang } = useLocale();
  const newest = view.activity.find((row) => row.id === id);
  const query = useMemo(() => (newest ? undefined : { id }), [id, newest]);
  const { page, feedback, refreshing } = useWalletPage(api.page, query);
  if (feedback) return feedback;
  if (refreshing) return <p role="status">{t('working')}</p>;
  const item = newest ?? page?.activity[0];
  if (!item)
    return (
      <>
        <Blank>{t('refreshFailed')}</Blank>
        <Action onClick={() => tab('activity')}>{t('activity')}</Action>
      </>
    );
  const url = toWalletUrl(item.receiptUrl, location.origin, true);
  return (
    <>
      <div className="w-hero w-receipt">
        <Banknote key={item.currency} currency={item.currency} />
        <Icon name={activityItem(item).icon} />
        <Money
          code={false}
          cents={item.amountCents}
          currency={item.currency}
          negative={item.direction === 'outflow'}
        />
        <bdi>{item.label || description(activityItem(item).description, 'payment')}</bdi>
        {item.reversed && <Status value="reversed" />}
      </div>
      <Group>
        <Row
          title={t('currency')}
          side={
            <span className="w-receipt-currency">
              <bdi>{item.currency}</bdi>
              <Flag currency={item.currency} />
            </span>
          }
        />
        <Row title={t('date')} side={when(lang, item.occurredAtMs)} />
        {!item.reversed && <ReceiptDelivery value={item.receiptDelivery} />}
        {item.referenceCode && (
          <Row title={t('reference')} detail={<bdi>{item.referenceCode}</bdi>} />
        )}
      </Group>
      {url && !item.reversed && (
        <a className="w-submit" href={url} target="_blank" rel="noopener noreferrer">
          {t('openReceipt')} <Icon name="send" />
        </a>
      )}
    </>
  );
}

export function Links() {
  const { view, go } = useWallet();
  const { t } = useLocale();
  return (
    <>
      {view.capabilities.requestCurrencies.length > 0 && (
        <Action onClick={() => go({ name: 'request' })}>
          <Icon name="plus" />
          {t('requestPay')}
        </Action>
      )}
      {view.links.length ? (
        view.links.map((link) => <PaymentLink link={link} key={link.id} />)
      ) : (
        <Blank>{t('noLinks')}</Blank>
      )}
    </>
  );
}

function PaymentLink({ link }: { link: WalletView['links'][number] }) {
  const { submit } = useWallet();
  const { t, lang } = useLocale();
  const expired = useExpired(link.expiresAt);
  const active = !expired && ['open', 'funded'].includes(link.status);
  return (
    <Group>
      <Row
        title={t(link.kind === 'claimable_link' ? 'claimLink' : 'requestPay')}
        detail={link.phone ? <bdi>{link.phone}</bdi> : undefined}
        side={<Money currency={link.currency} cents={link.amountCents} />}
      />
      <Row
        title={t('status')}
        detail={t('expires') + ' · ' + when(lang, link.expiresAt)}
        side={
          <Status
            value={active || !['open', 'funded'].includes(link.status) ? link.status : 'expired'}
          />
        }
      />
      {active && link.url && <Share href={link.url} phone={link.phone} />}
      {link.kind === 'claimable_link' &&
        (link.status === 'expired' || (expired && link.status === 'funded')) && (
          <Action subtle onClick={() => submit({ kind: 'return_link', id: link.id })}>
            {t('returnLink')}
          </Action>
        )}
      {active && link.kind === 'payment_request' && (
        <Action subtle onClick={() => submit({ kind: 'cancel_request', id: link.id })}>
          {t('cancelRequest')}
        </Action>
      )}
    </Group>
  );
}
