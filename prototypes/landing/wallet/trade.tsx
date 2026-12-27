import { UiSpecRenderer } from '@stellar-whatsapp/ui/json-render';
import { isolateLtr } from '../../../packages/i18n/src/locales';
import { formatQuoteAmount } from '../../../packages/i18n/src/quote';
import { LimitChoice } from './permissions';
import { useEffect, useRef, useMemo, useState } from 'react';
import type { MerchantHistoryQuery, ToolRemittanceEstimate } from '@stellar-whatsapp/intelligence';
import {
  type CashTerms,
  type CashLogin,
  cashPrefill,
  alertPrefill,
  parseMinor,
  toWalletUrl,
} from './api';
import { field, PaymentSource, paymentSource } from './payments';
import { rowId } from './dashboard';
import {
  useLocale,
  useWallet,
  useWalletPage,
  PageControls,
  useExpired,
  Action,
  Amount,
  Banknote,
  Blank,
  BrandText,
  Chat,
  Copy,
  Currency,
  Form,
  Group,
  Icon,
  Metrics,
  Flag,
  money,
  Money,
  Row,
  Share,
  ReceiptDelivery,
  Status,
  when,
  type Screen,
  type WalletCharge,
  type WalletQuote,
  type WalletView,
} from './ui';

function unique(list: string[]) {
  return [...new Set(list)];
}

const alertStatus = {
  active: 'alertActive',
  triggered: 'alertAccepted',
  delivery_failed: 'alertFailed',
  delivery_unconfirmed: 'alertUnconfirmed',
  paused: 'unavailableStatus',
  cancelled: 'unavailableStatus',
  unavailable: 'unavailableStatus',
} as const;

export function Exchange({ alertMode = false }: { alertMode?: boolean }) {
  const { view, submit, go, alert, selected } = useWallet();
  const { lang, t } = useLocale();
  const { capabilities, alerts } = view;
  const pairs = alertMode ? capabilities.alertPairs : capabilities.swapPairs;
  const [prefill] = useState(() => (alertMode ? alertPrefill(location.hash, pairs) : null));
  const [origin, selectFrom] = useState(prefill?.fromCurrency ?? '');
  const [destination, selectTo] = useState(prefill?.toCurrency ?? '');
  const [direction, setDirection] = useState<'above' | 'below'>(prefill?.direction ?? 'above');
  const [rate, setRate] = useState(prefill?.rate ?? '');
  const fromOptions = unique(pairs.map((pair) => pair.fromCurrency));
  const fromCurrency = fromOptions.includes(origin) ? origin : fromOptions[0];
  const source = paymentSource(view, selected, fromCurrency);
  const toOptions = unique(
    pairs.filter((pair) => pair.fromCurrency === fromCurrency).map((pair) => pair.toCurrency)
  );
  const toCurrency = toOptions.includes(destination) ? destination : toOptions[0];
  const [asset, chooseAsset] = useState('');
  const issuers = alertMode
    ? []
    : capabilities.swapPairs.filter(
        (pair) => pair.fromCurrency === fromCurrency && pair.toCurrency === toCurrency
      );
  const target = asset ? issuers.find((pair) => pair.toAsset === asset) : issuers[0];
  const flip =
    fromCurrency &&
    toCurrency &&
    pairs.some((pair) => pair.fromCurrency === toCurrency && pair.toCurrency === fromCurrency);
  const formatRate = new Intl.NumberFormat(lang, { maximumFractionDigits: 6 });
  function execute(data: FormData) {
    if (!fromCurrency || !toCurrency) return alert(t('noRate'));
    if (alertMode) {
      const rateMicros = parseMinor(String(data.get('rate')), 6);
      if (!rateMicros) return alert(t('invalidRate'));
      return submit({ kind: 'alert', fromCurrency, toCurrency, direction, rateMicros }, () => {
        if (location.hash.startsWith('#alert?'))
          history.replaceState(null, '', location.pathname + location.search);
        setRate('');
        go({ name: 'alerts' }, true);
      });
    }
    const amountCents = parseMinor(String(data.get('amount')));
    if (!amountCents) return alert(t('invalidAmount'));
    if (!target) return alert(t('noRate'));
    return submit(
      { kind: 'quote', fromCurrency, toCurrency, toAsset: target.toAsset, amountCents },
      (result) => {
        if (
          !result.quote ||
          result.quote.fromCurrency !== fromCurrency ||
          result.quote.toCurrency !== toCurrency ||
          result.quote.toAsset !== target.toAsset ||
          result.quote.amountCents !== amountCents
        )
          return alert(t('noRate'));
        go({ name: 'quote', quote: result.quote });
      }
    );
  }
  return (
    <>
      {fromCurrency && toCurrency ? (
        <Form
          submit={execute}
          button={t(alertMode ? 'createAlert' : 'getQuote')}
          disabled={!alertMode && (!source.compatible || !target)}
        >
          {alertMode ? (
            <div className="w-target">
              <span>{t('alertBase')}</span>
              <Currency
                currency={fromCurrency}
                currencies={fromOptions}
                onCurrency={(currency) => {
                  selectFrom(currency);
                  setRate('');
                }}
              />
            </div>
          ) : (
            <>
              <Amount
                title={t('source')}
                currency={fromCurrency}
                currencies={fromOptions}
                onCurrency={selectFrom}
              />
              <PaymentSource currency={fromCurrency} />
            </>
          )}
          <div className="w-target w-illustrated">
            <Banknote key={toCurrency} currency={toCurrency} />
            {flip && (
              <button
                type="button"
                className="w-flip"
                aria-label={t('swap')}
                onClick={() => {
                  setRate('');
                  selectFrom(toCurrency);
                  selectTo(fromCurrency);
                }}
              >
                <Icon name="exchange" />
              </button>
            )}
            <span>{t(alertMode ? 'alertQuote' : 'target')}</span>
            <Currency
              currency={toCurrency}
              currencies={toOptions}
              onCurrency={(currency) => {
                selectTo(currency);
                chooseAsset('');
                setRate('');
              }}
            />
          </div>
          {!alertMode && (
            <>
              {issuers.length > 1 && (
                <>
                  <p>{t('issuer')}</p>
                  <div className="w-segment grid" role="group" aria-label={t('issuer')}>
                    {issuers.map((pair) => (
                      <button
                        key={pair.toAsset}
                        type="button"
                        onClick={() => chooseAsset(pair.toAsset)}
                        aria-pressed={target === pair}
                      >
                        {pair.issuer}
                      </button>
                    ))}
                  </div>
                </>
              )}
              <p>
                {t('destination')} · {t('secondary')}
                {issuers.length === 1 && target ? ' · ' + target.issuer : ''}
              </p>
              {!target && <p role="alert">{t('noRate')}</p>}
            </>
          )}
          {alertMode && (
            <>
              <div className="w-segment">
                {(['above', 'below'] as const).map((dir) => (
                  <button
                    type="button"
                    key={dir}
                    aria-pressed={direction === dir}
                    onClick={() => setDirection(dir)}
                  >
                    {t(dir)}
                  </button>
                ))}
              </div>
              <label>
                {t('exchangeRate')}{' '}
                <bdi dir="ltr">
                  1 {fromCurrency} → {toCurrency}
                </bdi>
                <input
                  inputMode="decimal"
                  maxLength={20}
                  name="rate"
                  required
                  dir="ltr"
                  value={rate}
                  onChange={(event) => setRate(event.currentTarget.value)}
                />
              </label>
              <p className="w-caution">{t('alertConsent')}</p>
            </>
          )}
        </Form>
      ) : alertMode ? (
        <p className="w-caution">{t('noRate')}</p>
      ) : (
        <>
          <Blank />
          <Chat kind="swap" />
        </>
      )}
      {!alertMode && (capabilities.alertPairs.length > 0 || alerts.length > 0) && (
        <Action subtle onClick={() => go({ name: 'alerts' })}>
          <Icon name="timer" />
          {t('alerts')}
        </Action>
      )}
      {alertMode && alerts.length > 0 && (
        <Group title={t('alerts')}>
          {alerts.map((a) => (
            <div key={a.id}>
              <Row
                title={
                  <bdi>
                    {a.fromCurrency} → {a.toCurrency}
                  </bdi>
                }
                detail={t(alertStatus[a.status])}
                side={
                  <span>
                    <bdi>{formatRate.format(a.rateMicros / 1_000_000)}</bdi>
                    <br />
                    <small>{t(a.direction)}</small>
                  </span>
                }
              />
              {a.lastTriggeredAt && a.observedRateMicros != null && (
                <Row
                  title={when(lang, a.lastTriggeredAt)}
                  side={<bdi>{formatRate.format(a.observedRateMicros / 1_000_000)}</bdi>}
                />
              )}
              {(a.status === 'active' || a.status === 'unavailable') && (
                <Action subtle onClick={() => submit({ kind: 'cancel_alert', id: a.id })}>
                  {t('cancel')}
                </Action>
              )}
            </div>
          ))}
        </Group>
      )}
    </>
  );
}

export function Quote({ quote }: { quote: WalletQuote }) {
  const { t, lang } = useLocale();
  const { submit, back, view, selected } = useWallet();
  const { availableCents } = paymentSource(view, selected, quote.fromCurrency);
  const expired = useExpired(quote.expiresAt);
  const [limit, chooseLimit] = useState('');
  const minimum = formatQuoteAmount(quote.minReceiveAmount, lang) + ' ' + quote.toCurrency;
  const fee = formatQuoteAmount(quote.feeAmount, lang) + ' ' + quote.fromCurrency;
  const terms: [string, string][] = [
    [
      t('source'),
      isolateLtr(
        formatQuoteAmount((quote.amountCents / 100).toFixed(2), lang) + ' ' + quote.fromCurrency,
        lang
      ),
    ],
    [t('destination'), t('secondary') + ' · ' + quote.issuer],
  ];
  terms.push([t('minimum'), isolateLtr(minimum, lang)]);
  terms.push([
    t('exchangeRate'),
    isolateLtr(
      '1 ' +
        quote.fromCurrency +
        ' = ' +
        formatQuoteAmount(quote.rate, lang) +
        ' ' +
        quote.toCurrency,
      lang
    ),
  ]);
  terms.push([t('fee'), isolateLtr(fee, lang)]);
  terms.push([t('expires'), when(lang, quote.expiresAt)]);
  return (
    <>
      <div className="w-hero w-illustrated">
        <Banknote key={quote.toCurrency} currency={quote.toCurrency} />
        <span>{t('target')}</span>
        <bdi className="w-value" dir="ltr">
          {formatQuoteAmount(quote.receiveAmount, lang, quote.toCurrency)}
          <small> {quote.toCurrency}</small>
        </bdi>
        <div className="w-pair">
          <Currency currency={quote.fromCurrency} />
          <Icon name="forward" />
          <Currency currency={quote.toCurrency} />
        </div>
      </div>
      <Metrics items={terms} />
      <PaymentSource currency={quote.fromCurrency} amountCents={quote.amountCents} />
      {expired ? (
        <>
          <p role="alert">{t('rateExpired')}</p>
          <Action onClick={back}>{t('getQuote')}</Action>
        </>
      ) : (
        <>
          <p>{t('approvalHint')}</p>
          <div className="w-form">
            <LimitChoice
              scope="fx_convert"
              currency={quote.fromCurrency}
              value={limit}
              select={chooseLimit}
            />
          </div>
          <Action
            disabled={availableCents === null || quote.amountCents > availableCents}
            onClick={() =>
              submit({
                kind: 'swap',
                quoteId: quote.quoteId,
                ...(limit ? { delegationId: limit } : {}),
              })
            }
          >
            {t('review')} <Icon name="exchange" />
          </Action>
        </>
      )}
    </>
  );
}

const modes = {
  dynamic_qr: 'dynamicQr',
  static_qr: 'staticQr',
  payment_link: 'paymentLink',
  payment_code: 'paymentCode',
} as const;
function useChargePage(query?: MerchantHistoryQuery | string) {
  const { view, api } = useWallet();
  const params = useMemo(() => (typeof query === 'string' ? { id: query } : query), [query]);
  const result = useWalletPage(api.charges, params);
  return { ...result, page: params ? result.page : view };
}

export function Merchant({ screen }: { screen: Extract<Screen, { name: 'merchant' }> }) {
  const { view, go } = useWallet();
  const { t, lang } = useLocale();
  const { query, previous = [] } = screen;
  const [text, setText] = useState(query?.search ?? '');
  const { page, feedback } = useChargePage(query);
  const next = page?.nextChargeCursor;
  const { capabilities } = view;
  function browse({ search, filter, cursor }: MerchantHistoryQuery, cursors: string[] = []) {
    setText(search ?? '');
    go(
      {
        name: 'merchant',
        query: search || filter || cursor ? { search, filter, cursor } : undefined,
        previous: cursors,
      },
      true
    );
  }
  return (
    <>
      {capabilities.merchantCurrencies.length > 0 ? (
        <Action onClick={() => go({ name: 'charge' })}>
          <Icon name="merchant" />
          {t('charge')}
        </Action>
      ) : (
        <Blank />
      )}
      <Group>
        <Row
          title={t('reports')}
          detail={t('reportDetails')}
          leading={<Icon name="activity" />}
          open={() => go({ name: 'reports' })}
        />
        {capabilities.merchantWebhooks && (
          <Row
            title={t('webhooks')}
            detail={t('hookDescription')}
            leading={<Icon name="tools" />}
            open={() => go({ name: 'webhooks' })}
          />
        )}
      </Group>
      {!!(view.charges.length || query) && (
        <form
          className="w-form w-charge-search"
          role="search"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            browse({ search: text.trim(), filter: query?.filter });
          }}
        >
          <div className="w-segment" role="group" aria-label={t('charges')}>
            {([undefined, 'reusable', 'paid'] as const).map((filter) => (
              <button
                key={filter ?? 'all'}
                type="button"
                aria-pressed={filter === query?.filter}
                onClick={() => browse({ search: text.trim(), filter })}
              >
                {t(filter === 'paid' ? 'paidCharges' : (filter ?? 'all'))}
              </button>
            ))}
          </div>
          <div className="w-charge-query">
            <label>
              <input
                type="search"
                name="search"
                dir="auto"
                aria-label={t('chargeSearch')}
                placeholder={t('chargeSearch')}
                maxLength={160}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </label>
            <Action subtle type="submit">
              {t('search')}
            </Action>
            {query?.search && (
              <button
                type="button"
                aria-label={t('clearSearch')}
                onClick={() => browse({ filter: query.filter })}
              >
                <Icon name="close" />
              </button>
            )}
          </div>
        </form>
      )}
      {feedback ??
        (page?.charges.length ? (
          <Group title={t('charges')}>
            {page.charges.map((charge) => (
              <Row
                key={charge.id}
                title={<bdi>{charge.concept}</bdi>}
                detail={
                  <>
                    {when(lang, charge.createdAt)} <Status value={charge.status} />
                  </>
                }
                side={
                  charge.amountCents === null ? (
                    <Currency currency={charge.currency} />
                  ) : (
                    <Money cents={charge.amountCents} currency={charge.currency} />
                  )
                }
                open={() => go({ name: 'chargeDetails', id: charge.id })}
              />
            ))}
          </Group>
        ) : (
          <Blank>{t(query ? 'noMatchingCharges' : 'noCharges')}</Blank>
        ))}
      <PageControls
        pages={query?.cursor ? [...previous, query.cursor] : []}
        next={next}
        change={(pages) => browse({ ...query, cursor: pages.at(-1) }, pages.slice(0, -1))}
      />
      <Chat kind="merchant" />
    </>
  );
}

export function NewCharge() {
  const { view, submit, alert, go } = useWallet();
  const { t } = useLocale();
  const [mode, setMode] = useState<WalletCharge['mode']>('dynamic_qr');
  const currencies = view.capabilities.merchantCurrencies;
  const [preferred, select] = useState('');
  const currency = currencies.find((c) => c === preferred) ?? currencies[0];
  if (!currency) return <Blank />;
  function create(form: FormData) {
    if (!currency) return alert(t('noProvider'));
    const concept = field(form, 'concept');
    if (!concept) return alert(t('blocked'));
    const amountCents = mode === 'static_qr' ? undefined : parseMinor(String(form.get('amount')));
    if (amountCents === null) return alert(t('invalidAmount'));
    const branchId = field(form, 'branch'),
      registerId = field(form, 'register');
    return submit(
      {
        kind: 'charge',
        mode,
        currency,
        amountCents,
        concept,
        detail: field(form, 'detail'),
        branchId,
        registerId,
      },
      (result) => {
        if (!result.charge) return alert(t('unknownResult'));
        go({ name: 'chargeDetails', id: result.charge.id }, true);
      }
    );
  }
  return (
    <Form submit={create} button={t('charge')}>
      <div className="w-segment grid">
        {Object.entries(modes).map(([kind, label]) => (
          <button
            key={kind}
            type="button"
            aria-pressed={kind === mode}
            onClick={() => setMode(kind as WalletCharge['mode'])}
          >
            {t(label)}
          </button>
        ))}
      </div>
      {mode !== 'static_qr' ? (
        <Amount currency={currency} currencies={currencies} onCurrency={select} />
      ) : (
        <div className="w-target">
          <span>{t('currency')}</span>
          <Currency currency={currency} currencies={currencies} onCurrency={select} />
        </div>
      )}
      <label>
        {t('concept')}
        <input dir="auto" name="concept" required maxLength={100} />
      </label>
      <details>
        <summary>
          {t('details')} · {t('optional')}
        </summary>
        <label>
          {t('note')}
          <input dir="auto" name="detail" maxLength={140} />
        </label>
        <label>
          {t('branch')}
          <input dir="ltr" name="branch" pattern="[A-Za-z0-9_.:\\-]+" maxLength={120} />
        </label>
        <label>
          {t('register')}
          <input dir="ltr" name="register" pattern="[A-Za-z0-9_.:\\-]+" maxLength={120} />
        </label>
      </details>
    </Form>
  );
}

export function ChargeDetails({ id, refund = false }: { id: string; refund?: boolean }) {
  const { view, submit, go } = useWallet();
  const { t, lang } = useLocale();
  const [reason, setReason] = useState('');
  const current = view.charges.find((row) => row.id === id);
  const { page, feedback, refreshing } = useChargePage(
    current && current.status !== 'refund_pending' ? undefined : id
  );
  const charge = page?.charges.find((c) => c.id === id) ?? current;
  const retry = useExpired(charge?.refundRetryAt);
  const expired = useExpired(charge?.paymentCodeExpiresAt);
  if (feedback) return feedback;
  if (!charge) return <Blank>{t('invalidLink')}</Blank>;
  const qr = toWalletUrl(charge.qrSvgUrl, location.origin, true);
  const status = expired && charge.status === 'open' ? 'expired' : charge.status;
  const link = status === 'open' && toWalletUrl(charge.payUrl);
  const canRefund =
    (status === 'paid' || (status === 'refund_pending' && retry)) &&
    view.capabilities.sendCurrencies.some((c) => c === charge.currency);
  return (
    <>
      <div className="w-hero">
        {status === 'open' && qr && charge.mode.endsWith('_qr') && (
          <img className="w-qr" alt={t(modes[charge.mode])} src={qr} />
        )}
        <bdi>{charge.concept}</bdi>
        {charge.amountCents != null ? (
          <Money cents={charge.amountCents} currency={charge.currency} />
        ) : (
          <Currency currency={charge.currency} />
        )}
        <Status value={status} />
      </div>
      <ReceiptDelivery value={charge.receiptDelivery} />
      {link && charge.mode === 'payment_code' && charge.paymentCode && (
        <div className="w-pin">
          <bdi dir="ltr">{charge.paymentCode}</bdi>
          <Copy value={charge.paymentCode} label={t('copyCode')} />
        </div>
      )}
      {link && <Share href={link} />}
      <Group>
        <Row title={t('reference')} detail={<bdi dir="ltr">{charge.id}</bdi>} />
        <Row title={t('created')} side={when(lang, charge.createdAt)} />
        {status === 'open' && charge.expiresAt && (
          <Row title={t('expires')} side={when(lang, charge.expiresAt)} />
        )}
        <Copy label={t('copyReference')} value={charge.id} />
      </Group>
      {status === 'open' && (
        <Action subtle disabled={refreshing} onClick={() => submit({ kind: 'cancel_charge', id })}>
          {t('cancelCharge')}
        </Action>
      )}
      {canRefund &&
        (refund ? (
          <Form
            disabled={refreshing}
            submit={() => submit({ kind: 'refund', id, reason: reason.trim() || undefined })}
          >
            <label>
              <span>
                {t('reason')}
                <small>{t('optional')}</small>
              </span>
              <input
                name="reason"
                maxLength={140}
                dir="auto"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <p>{t('approvalHint')}</p>
          </Form>
        ) : (
          <Action disabled={refreshing} onClick={() => go({ name: 'refund', id })}>
            {t('refund')}
            <Icon name="back" />
          </Action>
        ))}
    </>
  );
}

export function CashDetails({ id }: { id: string }) {
  const { api } = useWallet();
  const { lang, auth } = useLocale();
  const query = useMemo(() => ({ id }), [id]);
  const { page, feedback, refreshing } = useWalletPage(api.cashPage, query);
  if (feedback) return feedback;
  if (refreshing || !page?.uiSpec || !page.cash[0]) return <p role="status">{auth.loading}</p>;
  return (
    <>
      <RampSession row={page.cash[0]} detailed />
      <div className="glass w-timeline">
        <UiSpecRenderer spec={page.uiSpec} locale={lang} compactTimeline />
      </div>
    </>
  );
}

export function CashHistory({ screen }: { screen: Extract<Screen, { name: 'cashHistory' }> }) {
  const { api, view, go } = useWallet();
  const { t } = useLocale();
  const cursor = screen.pages?.at(-1);
  const { page, feedback, refreshing } = useWalletPage(api.cashPage, cursor);
  const current = cursor ? page : view;
  return (
    <>
      {feedback ??
        (current?.cash.length ? (
          <Group>
            {current.cash.map((row) => (
              <RampSession key={row.id} row={row} />
            ))}
          </Group>
        ) : (
          <Blank>{t('noActivity')}</Blank>
        ))}
      <PageControls
        pages={screen.pages}
        next={current?.nextCashCursor}
        disabled={refreshing}
        change={(pages) => go({ name: 'cashHistory', pages }, true)}
      />
    </>
  );
}

export function Cash() {
  const { view, submit, alert, selected, api, task, go } = useWallet();
  const { t, description, lang } = useLocale();
  const {
    capabilities: { rampProviders },
    cash,
  } = view;
  const [prefill] = useState(() => cashPrefill(window.location.hash));
  const needsAttention = (row: WalletView['cash'][number]) => row.pickupAvailable || row.readyToPay;
  const pending = cash.filter(needsAttention);
  const history = cash.filter((row) => !needsAttention(row));
  const optionKey = (p: (typeof rampProviders)[number]) => p.id + '/' + p.currency;
  const [option, choose] = useState(() => {
    const active = view.insights.balanceContext.accounts.find((row) => rowId(row) === selected);
    const provider = prefill
      ? rampProviders.find((row) => row.id === 'moneygram' && row.modes.includes(prefill.mode))
      : selected
        ? rampProviders.find((row) => row.currency === active?.currency)
        : rampProviders[0];
    return provider ? optionKey(provider) : '';
  });
  const [preference, direction] = useState<'deposit' | 'withdraw'>(prefill?.mode ?? 'deposit');
  const [initial, setInitial] = useState(prefill?.amount);
  useEffect(() => {
    if (/^#(moneygram|pickup)\?/.test(window.location.hash))
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }, []);
  const [login, setLogin] = useState<CashLogin>();
  const loginExpired = useExpired(login?.expiresAt);
  const [location, setLocation] = useState('');
  const [estimate, showEstimate] = useState<ToolRemittanceEstimate | null>(null);
  const [terms, updateTerms] = useState<CashTerms | null | 'failed'>(null);
  const [revision, reload] = useState(0);
  const expired = useExpired(estimate?.expiresAt);
  const selectedProvider = rampProviders.find((p) => optionKey(p) === option);
  const { availableCents } = paymentSource(view, selected, selectedProvider?.currency);
  const cashPartner = selectedProvider?.id === 'moneygram';
  const prompt = selectedProvider?.requiresPasskey && !loginExpired ? login : undefined;
  useEffect(() => {
    if (!cashPartner) return;
    let closed = false;
    api.cashTerms().then(
      (value) => {
        if (!closed) updateTerms(value);
      },
      () => {
        if (!closed) updateTerms('failed');
      }
    );
    return () => {
      closed = true;
    };
  }, [api, cashPartner, revision]);
  const active = terms && terms !== 'failed' ? terms : null;
  const modes = selectedProvider?.modes.filter((key) => !cashPartner || active?.[key]) ?? [];
  const mode = modes.includes(preference) || initial ? preference : (modes[0] ?? preference);
  const supported = modes.includes(mode);
  const limits = cashPartner ? active?.[mode] : null;
  const countries = selectedProvider?.countries?.[mode] ?? [];
  const country = countries.includes(location) ? location : countries[0];
  const names =
    country && typeof Intl.DisplayNames === 'function'
      ? new Intl.DisplayNames([lang], { type: 'region' })
      : null;
  const applicable = !!country && cashPartner && mode === 'withdraw' && active?.estimates;
  const result =
    applicable && estimate?.destinationCountry === country && !expired ? estimate : null;
  const range: string[] = [];
  if (limits?.minimumCents != null)
    range.push(t('cashMinimum') + ' ' + money(lang, limits.minimumCents));
  if (limits?.maximumCents != null)
    range.push(t('maximum') + ' ' + money(lang, limits.maximumCents));
  function clearCashInput() {
    setLogin(undefined);
    alert('');
    showEstimate(null);
  }
  function changeProvider(key: string) {
    updateTerms(null);
    clearCashInput();
    setLocation('');
    setInitial(undefined);
    choose(key);
  }
  function readAmount(form: FormData) {
    const cents = parseMinor(String(form.get('amount')));
    if (!cents) alert(t('invalidAmount'));
    else if (limits?.minimumCents != null && cents < limits.minimumCents) alert(t('tooSmall'));
    else if (limits?.maximumCents != null && cents > limits.maximumCents) alert(t('tooLarge'));
    else if (mode === 'withdraw' && availableCents === null) alert(t('unavailable'));
    else if (mode === 'withdraw' && cents > (availableCents ?? 0)) alert(t('overBalance'));
    else return cents;
    return null;
  }
  return (
    <>
      {pending.length > 0 && (
        <Group title={t('required')}>
          {pending.map((row) => (
            <RampSession key={row.id} row={row} />
          ))}
        </Group>
      )}
      {selectedProvider ? (
        <Form
          disabled={!supported || (mode === 'withdraw' && !availableCents)}
          submit={(form) => {
            const amountCents = readAmount(form);
            if (!amountCents) return;
            submit(
              {
                kind: 'ramp',
                provider: selectedProvider.id,
                currency: selectedProvider.currency,
                mode,
                amountCents,
              },
              (result) => setLogin(result.cashLogin),
              prompt,
              () => setLogin(undefined)
            );
          }}
          button={
            <>
              <BrandText
                text={prompt ? t('cashSign') : t('continue') + ' · ' + selectedProvider.name}
              />
              <Icon name={prompt ? 'shield' : 'send'} />
            </>
          }
        >
          {rampProviders.length > 1 && (
            <label>
              {t('provider')}
              <select
                value={optionKey(selectedProvider)}
                onChange={(e) => changeProvider(e.target.value)}
              >
                {rampProviders.map((provider) => (
                  <option value={optionKey(provider)} key={optionKey(provider)}>
                    {provider.name} · {provider.currency}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="w-segment">
            {(['deposit', 'withdraw'] as const).map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={mode === key}
                disabled={!modes.includes(key)}
                onClick={() => {
                  clearCashInput();
                  if (key !== preference) setInitial(undefined);
                  direction(key);
                }}
              >
                {description(key)}
              </button>
            ))}
          </div>
          {country && supported && (
            <label className="w-cash-country">
              <span>
                {mode === 'deposit' ? t('depositMarket') : t('pickupMarket')}
                <Flag currency={country} />
              </span>
              <select
                value={country}
                onChange={(e) => {
                  clearCashInput();
                  setLocation(e.target.value);
                }}
              >
                {countries.map((id) => (
                  <option key={id} value={id}>
                    {names?.of(id) ?? id}
                  </option>
                ))}
              </select>
            </label>
          )}
          <Amount
            key={option + (prefill ? preference : '')}
            initial={initial}
            currency={selectedProvider.currency}
            artwork={country}
            onEdit={clearCashInput}
          />
          {cashPartner && (
            <div className="w-cash-limits" role="status">
              <span>
                {terms === null ? (
                  <BrandText text={t('readingLimits')} />
                ) : terms === 'failed' ? (
                  t('cashUnavailable')
                ) : !supported ? (
                  t('noProvider')
                ) : (
                  range.join(' · ')
                )}
              </span>
              {terms !== null && (
                <button
                  type="button"
                  aria-label={t('refresh') + ' · ' + t('cashLimits')}
                  onClick={() => {
                    clearCashInput();
                    updateTerms(null);
                    reload((prev) => prev + 1);
                  }}
                >
                  <Icon name="reset" />
                </button>
              )}
            </div>
          )}
          {!supported ? null : mode === 'withdraw' ? (
            <PaymentSource currency={selectedProvider.currency} />
          ) : (
            <p>
              {t('destination')} · {t('primary')}
            </p>
          )}
          {applicable && supported && (
            <Action
              subtle
              disabled={!availableCents}
              onClick={(event) => {
                const form = event.currentTarget.form;
                if (!form || !country) return;
                const cents = readAmount(new FormData(form));
                if (cents)
                  void task(async () => {
                    showEstimate(null);
                    showEstimate(await api.cashEstimate(country, cents));
                  });
              }}
            >
              {t('cashFees')}
              <Icon name="next" />
            </Action>
          )}
          {result && (
            <Metrics
              items={[
                [t('fee'), money(lang, result.feeCents)],
                [t('cashProceeds'), money(lang, result.receiveAmountCents)],
                [t('expires'), when(lang, result.expiresAt)],
              ]}
            />
          )}
          {applicable && expired && <p role="status">{t('expired')}</p>}
          {modes.length === 1 && supported && (
            <p>
              {description(mode === 'deposit' ? 'withdraw' : 'deposit')} · {t('unavailableStatus')}
            </p>
          )}
          {supported && (
            <p role="status" className={prompt ? 'w-cash-login' : ''}>
              <BrandText
                text={
                  loginExpired
                    ? t('cashExpired')
                    : prompt
                      ? t('cashAccess')
                      : country
                        ? t('confirmMarket')
                        : t('cashVisit')
                }
              />
            </p>
          )}
        </Form>
      ) : (
        <>
          <Blank>{t('noProvider')}</Blank>
          {rampProviders.map((provider) => (
            <Action key={optionKey(provider)} onClick={() => changeProvider(optionKey(provider))}>
              {provider.name} · {provider.currency}
            </Action>
          ))}
        </>
      )}
      {history.length > 0 && (
        <Group title={t('activity')}>
          {history.slice(0, 3).map((row) => (
            <RampSession key={row.id} row={row} />
          ))}
        </Group>
      )}
      {(view.nextCashCursor || history.length > 3) && (
        <Action subtle onClick={() => go({ name: 'cashHistory' })}>
          {t('cashHistory')}
          <Icon name="next" />
        </Action>
      )}
      <Chat kind="moneygram" />
    </>
  );
}

function PickupReference({ id }: { id: string }) {
  const { t } = useLocale();
  const { api, task } = useWallet();
  const [reference, show] = useState<string | null>(null);
  const generation = useRef(0);
  useEffect(() => {
    const hide = () => {
      generation.current++;
      show(null);
    };
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', hide);
    return () => {
      generation.current++;
      window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', hide);
    };
  }, []);
  if (!reference)
    return (
      <Action
        subtle
        onClick={() =>
          task(async () => {
            const attempt = ++generation.current;
            const value = await api.cashReference(id);
            if (!document.hidden && attempt === generation.current) show(value);
          })
        }
      >
        {t('pickupReveal')}
        <Icon name="shield" />
      </Action>
    );
  return (
    <div className="w-reference">
      <output dir="ltr">{reference}</output>
      <p>{t('pickupHint')}</p>
      <Action subtle onClick={() => show(null)}>
        {t('pickupHide')}
        <Icon name="close" />
      </Action>
    </div>
  );
}

function RampSession({ row, detailed }: { row: WalletView['cash'][number]; detailed?: boolean }) {
  const { submit, view, selected, go } = useWallet();
  const { availableCents } = paymentSource(view, selected, row.currency);
  const { t, lang, description } = useLocale();
  const active = !useExpired(row.expiresAt);
  const url = active && toWalletUrl(row.url);
  const title = <BrandText text={description(row.mode) + ' · ' + row.provider} />;
  const status =
    row.mode === 'withdraw' && row.status === 'completed' ? (
      <span className="w-status">{t('collectedCash')}</span>
    ) : (
      <Status value={!active && (row.readyToPay || row.url) ? 'expired' : row.status} />
    );
  const amount = row.amountCents !== null && (
    <Money cents={row.amountCents} currency={row.currency} />
  );
  return (
    <div className={detailed ? 'w-cash-detail' : undefined}>
      {detailed ? (
        <div className="w-hero w-receipt">
          <Banknote currency={row.currency} />
          <bdi>{title}</bdi>
          {amount}
          {status}
        </div>
      ) : (
        <Row
          title={title}
          detail={status}
          side={amount}
          open={() => go({ name: 'cashDetails', id: row.id })}
        />
      )}

      {row.pickupAvailable && <PickupReference id={row.id} />}
      {active && row.readyToPay ? (
        <>
          <PaymentSource currency={row.currency} amountCents={row.amountCents} />
          <Action
            disabled={
              !row.amountCents || availableCents === null || row.amountCents > availableCents
            }
            onClick={() => submit({ kind: 'cashout', id: row.id })}
          >
            {t('review')}
            <Icon name="shield" />
          </Action>
        </>
      ) : (
        url && (
          <a className="w-secondary" href={url} rel="noopener noreferrer">
            {t('continue')}
            <Icon name="send" />
          </a>
        )
      )}
      {url && (
        <small className="w-expiry">
          {t('expires')} · {when(lang, row.expiresAt)}
        </small>
      )}
    </div>
  );
}
