import { LimitChoice } from './permissions';
import { useEffect, useState } from 'react';
import {
  ascii,
  chargePrefill,
  parseIncoming,
  parseMinor,
  toWalletUrl,
  type Incoming,
  type Preview,
  type LinkStatus,
} from './api';
import { actionable, rowId } from './dashboard';
import { RequestsToPay } from './history';
import {
  useLocale,
  useWallet,
  useExpired,
  Action,
  Amount,
  Avatar,
  Bird,
  Blank,
  BrandText,
  Chat,
  Currency,
  Form,
  Group,
  Icon,
  Money,
  Row,
  ReceiptDelivery,
  Share,
  Status,
  when,
  type WalletAction,
  type WalletView,
} from './ui';

export const field = (data: FormData, key: string) =>
  String(data.get(key) ?? '').trim() || undefined;
type Payment = Extract<WalletAction, { kind: 'send' }>;
const cleanPhone = (raw: string) => ascii(raw).replace(/[ ().-]/g, '');
const phoneShape = /^\+?[1-9]\d{6,14}$/;

export function paymentSource(
  view: WalletView,
  selected: string | null,
  currency: string | undefined
) {
  const balance = view.insights.balanceContext;
  const main = balance.accounts.find(
    (row) => row.account === 'primary' && row.currency === currency
  );
  const compatible = !selected || (main !== undefined && rowId(main) === selected);
  const availableCents = compatible && view.balances !== null ? (main?.availableCents ?? 0) : null;
  return { compatible, availableCents };
}

export function PaymentSource({
  currency,
  amountCents,
}: {
  currency: string;
  amountCents?: number | null;
}) {
  const { view, selected, go } = useWallet();
  const { t } = useLocale();
  const { compatible, availableCents } = paymentSource(view, selected, currency);
  if (!compatible)
    return (
      <>
        <p className="w-caution">{t('chooseMain')}</p>
        <Action subtle onClick={() => go({ name: 'balances' })}>
          {t('balances')}
        </Action>
      </>
    );
  return (
    <Group>
      <Row
        title={t('primary')}
        detail={
          availableCents !== null && availableCents < (amountCents ?? 1)
            ? t('overBalance')
            : t('available')
        }
        side={
          availableCents === null ? (
            t('unavailable')
          ) : (
            <Money cents={availableCents} currency={currency} />
          )
        }
      />
    </Group>
  );
}

function Phone({
  phone,
  change,
  optional = false,
}: {
  phone: string;
  change: (phone: string) => void;
  optional?: boolean;
}) {
  const { t } = useLocale();
  return (
    <label>
      <span>
        <BrandText text={t('number')} />
        {optional && <small>{t('optional')}</small>}
      </span>
      <input
        type="tel"
        autoComplete="off"
        dir="ltr"
        name="phone"
        value={phone}
        onChange={(e) => change(e.target.value)}
        placeholder="+"
        maxLength={30}
        required={!optional}
      />
      <small>{t('prefix')}</small>
    </label>
  );
}

export function Compose({
  request = false,
  initialPhone,
}: {
  request?: boolean;
  initialPhone?: string;
}) {
  const { view, submit, alert, selected, setSelected, go } = useWallet();
  const { t } = useLocale();
  const { sendCurrencies, claimCurrencies, requestCurrencies } = view.capabilities;
  const [mode, setMode] = useState<Payment['recipient']['kind']>('phone');
  const [phone, setPhone] = useState(initialPhone ?? '');
  const [limit, chooseLimit] = useState('');
  const [preferred, select] = useState(() =>
    selected
      ? view.insights.balanceContext.accounts.find((row) => rowId(row) === selected)?.currency
      : (request ? requestCurrencies : sendCurrencies)[0]
  );
  const currencies = request
    ? requestCurrencies
    : mode === 'link'
      ? claimCurrencies
      : sendCurrencies;
  const currency = currencies.find((c) => c === preferred);
  const source = paymentSource(view, selected, currency);
  const modes: Payment['recipient']['kind'][] = [
    ...(sendCurrencies.length ? (['phone', 'wallet'] as const) : []),
    ...(claimCurrencies.length ? (['link'] as const) : []),
  ];
  if (!currency || !source.compatible)
    return (
      <>
        <Blank>{t(selected || preferred ? 'chooseMain' : 'noProvider')}</Blank>
        {selected || preferred ? (
          <Action onClick={() => go({ name: 'balances' })}>{t('balances')}</Action>
        ) : (
          <Chat kind={request ? 'menu' : 'send'} />
        )}
      </>
    );
  const contacts = view.contacts.filter(
    (person) => phone === '' || person.phone.includes(cleanPhone(phone).replace(/^\+/, ''))
  );
  function send(data: FormData) {
    const normalized = cleanPhone(phone);
    const note = field(data, 'note');
    const amountCents = parseMinor(String(data.get('amount')));
    if (!amountCents) return alert(t('invalidAmount'));
    if (mode === 'phone' && (!request || normalized) && !phoneShape.test(normalized))
      return alert(t('invalidPhone'));
    if (!currency) return alert(t('noProvider'));
    if (request)
      return submit({
        kind: 'request',
        phone: normalized || undefined,
        amountCents,
        currency,
        note,
      });
    if (source.availableCents === null) return alert(t('unavailable'));
    if (amountCents > source.availableCents) return alert(t('overBalance'));
    const address = field(data, 'address');
    if (mode === 'wallet' && (!address || !/^[GCM][A-Z2-7]{55,68}$/.test(address)))
      return alert(t('invalidAddress'));
    const recipient: Payment['recipient'] =
      mode === 'phone'
        ? { kind: mode, phone: normalized }
        : mode === 'wallet'
          ? { kind: mode, address: address! }
          : { kind: 'link' };
    if (limit && currency !== 'USD') return alert(t('permissionError'));
    return submit({
      kind: 'send',
      source: 'primary',
      amountCents,
      currency,
      recipient,
      note,
      ...(limit ? { delegationId: limit } : {}),
    });
  }
  return (
    <Form submit={send} disabled={!request && !source.availableCents}>
      <Amount
        currency={currency}
        currencies={currencies}
        onCurrency={(next) => {
          setSelected(null);
          select(next);
        }}
      />
      {request ? (
        <p>
          {t('destination')} · {t('primary')}
        </p>
      ) : (
        <PaymentSource currency={currency} />
      )}
      {!request && (
        <div className="w-segment">
          {modes.map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={mode === key}
              onClick={() => setMode(key)}
            >
              {key === 'phone' ? (
                <BrandText text={t('whatsapp')} />
              ) : (
                t(key === 'wallet' ? 'address' : 'link')
              )}
            </button>
          ))}
        </div>
      )}
      {mode === 'phone' ? (
        <>
          <Phone phone={phone} change={setPhone} optional={request} />
          {contacts.length > 0 && (
            <div className="w-contacts">
              {contacts.map((person) => (
                <button
                  type="button"
                  key={person.id}
                  onClick={() => setPhone('+' + person.phone.replace(/^\+/, ''))}
                  aria-pressed={
                    cleanPhone(phone).replace(/^\+/, '') === person.phone.replace(/^\+/, '')
                  }
                >
                  <Avatar person={person} />
                  <span>{person.name}</span>
                </button>
              ))}
            </div>
          )}
        </>
      ) : mode === 'wallet' ? (
        <label>
          {t('address')}
          <textarea
            required
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            dir="ltr"
            name="address"
            rows={2}
            maxLength={69}
          />
        </label>
      ) : (
        <p className="w-caution">{t('claimHint')}</p>
      )}
      <label>
        <span>
          {t('note')}
          <small>{t('optional')}</small>
        </span>
        <input name="note" maxLength={140} dir="auto" />
      </label>
      {!request && (
        <LimitChoice scope="remittance" currency={currency} value={limit} select={chooseLimit} />
      )}
      <p>{t('approvalHint')}</p>
    </Form>
  );
}

export function Contacts() {
  const { view, go, submit } = useWallet();
  const { t } = useLocale();
  const [selected, select] = useState('');
  return (
    <>
      <Action onClick={() => go({ name: 'addContact' })}>
        <Icon name="plus" />
        {t('addContact')}
      </Action>
      {view.contacts.length ? (
        <Group>
          {view.contacts.map((contact) => (
            <div key={contact.id}>
              <Row
                open={() => select(selected === contact.id ? '' : contact.id)}
                leading={<Avatar person={contact} />}
                title={<bdi>{contact.name}</bdi>}
                detail={<bdi dir="ltr">{contact.phone}</bdi>}
              />
              {selected === contact.id && (
                <div className="w-choices">
                  {!!view.capabilities.sendCurrencies.length && (
                    <button
                      type="button"
                      onClick={() => go({ name: 'send', phone: contact.phone })}
                    >
                      {t('send')}
                    </button>
                  )}
                  {!!view.capabilities.requestCurrencies.length && (
                    <button
                      type="button"
                      onClick={() => go({ name: 'request', phone: contact.phone })}
                    >
                      {t('request')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => submit({ kind: 'remove_contact', id: contact.id })}
                  >
                    {t('remove')}
                  </button>
                </div>
              )}
            </div>
          ))}
        </Group>
      ) : (
        <Blank>
          <BrandText text={t('noContacts')} />
        </Blank>
      )}
    </>
  );
}
export function NewContact() {
  const { submit, alert, go } = useWallet();
  const { t } = useLocale();
  const [phone, setPhone] = useState('');
  return (
    <Form
      submit={(data) => {
        const normalized = cleanPhone(phone);
        const name = field(data, 'name');
        if (!phoneShape.test(normalized)) return alert(t('invalidPhone'));
        if (!name) return alert(t('blocked'));
        submit({ kind: 'save_contact', name, phone: normalized }, () =>
          go({ name: 'contacts' }, true)
        );
      }}
      button={t('save')}
    >
      <label>
        {t('contactName')}
        <input autoComplete="off" required maxLength={100} name="name" dir="auto" />
      </label>
      <Phone phone={phone} change={setPhone} />
    </Form>
  );
}

export function Code() {
  const { go, alert } = useWallet();
  const { t } = useLocale();
  function read(form: FormData) {
    const raw = ascii(String(form.get('code')));
    if (/^\d{6}$/.test(raw)) return go({ name: 'payment', incoming: { kind: 'code', id: raw } });
    const url = toWalletUrl(raw, location.origin, true);
    if (!url) return alert(t('invalidLink'));
    const { pathname, searchParams, hash } = new URL(url);
    const match = /^\/(pay\/m|pay|claim)\/([\w.:-]+)\/?$/.exec(pathname);
    const parsed = match
      ? parseIncoming(
          '#' +
            (match[1] === 'pay/m' ? 'charge' : match[1]) +
            '?' +
            new URLSearchParams({ id: match[2]!, code: searchParams.get('code') ?? '' })
        )
      : parseIncoming(hash);
    if (!parsed) return alert(t('invalidLink'));
    go({ name: 'payment', incoming: parsed });
  }
  return (
    <Form submit={read}>
      <label>
        {t('paymentCode')}
        <input
          name="code"
          dir="ltr"
          required
          spellCheck={false}
          autoCapitalize="off"
          maxLength={1000}
        />
        <small>{t('enterCode')}</small>
      </label>
    </Form>
  );
}

function ClaimResult({ value, item }: { value: LinkStatus; item?: Preview }) {
  const { t, description } = useLocale();
  const { tab } = useWallet();
  const waiting = value === 'redeeming';
  const received = value === 'claimed';
  return (
    <>
      <div className="w-hero">
        <Icon name={received ? 'check' : waiting ? 'timer' : 'activity'} />
        <h3 role="status">
          {received ? t('received') : waiting ? t('waiting') : description(value)}
        </h3>
        {item?.amountCents != null && <Money cents={item.amountCents} currency={item.currency} />}
        {item && <bdi>{item.label}</bdi>}
      </div>
      <Action onClick={() => tab('activity')}>{t('activity')}</Action>
    </>
  );
}
export function ClaimStatus({ id, status }: { id: string; status: 'submitted' | 'confirmed' }) {
  const { view, api } = useWallet();
  const [item, set] = useState<Preview>();
  const [failed, fail] = useState(false);
  const { t } = useLocale();
  useEffect(() => {
    let active = true;
    api
      .preview({ kind: 'claimable_link', id })
      .then((value) => {
        if (active) {
          set(value);
          fail(false);
        }
      })
      .catch(() => {
        if (active) fail(true);
      });
    return () => {
      active = false;
    };
  }, [id, api, view]);
  const latest = item?.status;
  const value =
    latest && latest !== 'funded' ? latest : status === 'confirmed' ? 'claimed' : 'redeeming';
  return (
    <>
      {failed && <p role="alert">{t('refreshFailed')}</p>}
      <ClaimResult value={value} item={item} />
    </>
  );
}

export function IncomingPayment({ incoming }: { incoming: Incoming }) {
  const { api, submit, task, go, alert, view, selected } = useWallet();
  const { t } = useLocale();
  const [item, set] = useState<Preview>();
  const [failed, fail] = useState(false);
  const [attempt, repeat] = useState(0);
  useEffect(() => {
    let visible = true;
    fail(false);
    api
      .preview(incoming)
      .then((value) => {
        if (visible) set(value);
      })
      .catch(() => {
        if (visible) fail(true);
      });
    return () => {
      visible = false;
    };
  }, [api, incoming, attempt, view]);
  if (failed)
    return (
      <>
        <Blank>{t('invalidLink')}</Blank>
        <Action subtle onClick={() => repeat(attempt + 1)}>
          {t('refresh')}
        </Action>
      </>
    );
  if (!item) return <p role="status">{t('working')}</p>;
  const redeem = incoming.kind === 'claimable_link';
  if (redeem && item.status && item.status !== 'funded')
    return <ClaimResult value={item.status} item={item} />;
  if (!redeem && !view.capabilities.sendCurrencies.some((currency) => currency === item.currency))
    return (
      <>
        <Blank />
        <Chat />
      </>
    );
  const openAmount = item.amountCents === null;
  const { availableCents } = paymentSource(view, selected, item.currency);
  function apply(form: FormData) {
    if (!item) return;
    if (incoming.kind === 'claimable_link') {
      return task(async () => {
        const status = await api.redeem(incoming);
        go({ name: 'claimStatus', status, id: incoming.id }, true);
      });
    }
    const amountCents = openAmount ? parseMinor(String(form.get('amount'))) : undefined;
    if (amountCents === null) return alert(t('invalidAmount'));
    if (availableCents === null) return alert(t('unavailable'));
    if ((item.amountCents ?? amountCents ?? 0) > availableCents) return alert(t('overBalance'));
    if (incoming.kind === 'payment_request') return submit({ kind: 'pay_request', id: item.id });
    return submit({ kind: 'pay_charge', id: item.id, amountCents });
  }
  return (
    <Form
      submit={apply}
      button={t(redeem ? 'claim' : 'review')}
      disabled={!redeem && (availableCents === null || availableCents < (item.amountCents ?? 1))}
    >
      {openAmount ? (
        <Amount currency={item.currency} initial={chargePrefill(incoming, item)} />
      ) : (
        <div className="w-hero">
          <Currency currency={item.currency} />
          <Money cents={item.amountCents!} currency={item.currency} code={false} />
        </div>
      )}
      <Group>
        <Row title={t(redeem ? 'receiveLink' : 'pay')} detail={<bdi>{item.label}</bdi>} />
        {item.note && <Row title={t('note')} detail={<bdi>{item.note}</bdi>} />}
      </Group>
      {!redeem && <PaymentSource currency={item.currency} amountCents={item.amountCents} />}
      {!redeem && <p>{t('approvalHint')}</p>}
    </Form>
  );
}

export function Approvals() {
  const { view, go } = useWallet();
  const { lang, t, description } = useLocale();
  const { approvals, requests, links } = view;
  if (!approvals.length && !requests.length) return <Blank>{t('noApprovals')}</Blank>;
  /** Confirming a request or a link only creates it, so its own record says where it stands. */
  const statusOf = ({ status, linkId }: (typeof approvals)[number]) =>
    (status === 'confirmed' && links.find((link) => link.id === linkId)?.status) || status;
  return (
    <>
      <RequestsToPay />
      {approvals.length > 0 && (
        <Group title={requests.length > 0 && t('approvals')}>
          {approvals.map((item) => (
            <Row
              key={item.id}
              open={() => go({ name: 'approval', id: item.id })}
              title={<bdi>{item.label || description(item.kind, 'approvalHint')}</bdi>}
              detail={
                <>
                  {when(lang, item.createdAt)}
                  <br />
                  <Status value={statusOf(item)} />
                </>
              }
              side={
                item.amountCents > 0 ? (
                  <Money cents={item.amountCents} currency={item.currency} />
                ) : null
              }
            />
          ))}
        </Group>
      )}
    </>
  );
}

export function Approval({ id }: { id: string }) {
  const { view, submit, go } = useWallet();
  const { lang, t, description } = useLocale();
  const item = view.approvals.find((row) => row.id === id);
  const expired = useExpired(item?.expiresAt);
  const storedLink = item?.linkId ? view.links.find((link) => link.id === item.linkId) : null;
  const linkExpired = useExpired(storedLink?.expiresAt);
  if (!item) return <Blank>{t('noApprovals')}</Blank>;
  const url = toWalletUrl(item.approvalUrl);
  const complete = item.status === 'confirmed';
  const linkedStatus =
    complete && storedLink
      ? linkExpired && ['open', 'funded'].includes(storedLink.status)
        ? 'expired'
        : storedLink.status
      : null;
  const title =
    complete && item.kind === 'transfer' ? t('sent') : description(item.kind, 'payment');
  const canReview = !expired && actionable(item);
  const link =
    complete && !linkExpired ? toWalletUrl(storedLink ? storedLink.url : item.linkUrl) : null;
  return (
    <>
      <div className="w-hero">
        <Bird />
        <h3>{title}</h3>
        {item.amountCents > 0 && <Money cents={item.amountCents} currency={item.currency} />}
        <bdi>{item.label}</bdi>
        <Status
          value={
            linkedStatus ?? (!canReview && item.status === 'pending' ? 'expired' : item.status)
          }
        />
      </div>
      <Group>
        <Row title={t('created')} side={when(lang, item.createdAt)} />
        {canReview && <Row title={t('expires')} side={when(lang, item.expiresAt)} />}
        {item.phone && <Row title={t('contact')} side={<bdi dir="ltr">{item.phone}</bdi>} />}
        <ReceiptDelivery value={item.receiptDelivery} />
      </Group>
      {item.status === 'unconfirmed' && <p role="status">{t('checkActivityFirst')}</p>}
      {item.status === 'reauthorization_required' && (
        <>
          <p role="status">{t('refreshTerms')}</p>
          {item.kind === 'cctp_convert' && view.capabilities.swapPairs.length > 0 && (
            <Action onClick={() => go({ name: 'swap' })}>{t('swap')}</Action>
          )}
        </>
      )}
      {item.receiptDelivery === 'unconfirmed' && (
        <p role="status">
          <BrandText text={t('deliveryUnconfirmed')} />
        </p>
      )}
      {canReview && (
        <>
          <p>{t('approvalHint')}</p>
          {url ? (
            <>
              <Action onClick={() => submit({ kind: 'retry_approval', id })}>
                {t('review')}
                <Icon name="shield" />
              </Action>
              <Action subtle onClick={() => submit({ kind: 'cancel_approval', id })}>
                {t('reject')}
              </Action>
            </>
          ) : (
            <Chat />
          )}
        </>
      )}
      {link ? (
        <Share href={link} phone={item.phone ?? storedLink?.phone} />
      ) : (
        complete &&
        ['claimable_link', 'payment_request'].includes(item.kind) && (
          <Action onClick={() => go({ name: 'links' })}>{t('links')}</Action>
        )
      )}
    </>
  );
}
