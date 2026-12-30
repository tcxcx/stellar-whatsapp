import { useMemo } from 'react';
import type { ActivityEntry, ActivityLine } from '../../../packages/activity/src';
import {
  activityText,
  dayOf,
  fill,
  hasMoved,
  lineCaption,
  lineTitle,
  statusText,
  waitsForMe,
} from '../../../packages/activity/src/text';
import { isolateLtr } from '../../../packages/i18n/src/locales';
import { formatQuoteAmount } from '../../../packages/i18n/src/quote';
import { historyFile, toWalletUrl, type HistoryFilter } from './api';
import { actionable, LinkActions } from './dashboard';
import { field } from './payments';
import {
  useLocale,
  useWallet,
  useWalletPage,
  Action,
  Avatar,
  Banknote,
  Blank,
  Copy,
  Currency,
  Flag,
  Group,
  Icon,
  Money,
  PageControls,
  ReceiptDelivery,
  Row,
  Status,
  money,
  when,
  type Screen,
  type WalletView,
} from './ui';

function symbol({ kind, flow, status }: ActivityLine) {
  if (status === 'returned') return 'reset';
  if (kind === 'savings') return 'savings';
  return ({ in: 'withdraw', out: 'send', self: 'swap' } as const)[flow];
}

/** A day from a date field has no time zone, so it must not move when it is shown. */
const pickedDay = (lang: string, day: string) =>
  new Date(day).toLocaleDateString(lang, { dateStyle: 'medium', timeZone: 'UTC' });

function Face({ line }: { line: ActivityLine }) {
  const phone = line.party?.startsWith('+') ? line.party : '';
  return <Avatar person={{ name: phone ? null : line.party, phone, avatarUrl: null }} />;
}

function Mark({ entry }: { entry: ActivityEntry }) {
  if (!entry.people) return <Icon name={symbol(entry)} />;
  return (
    <span className="w-faces">
      {entry.people.slice(0, 2).map((person) => (
        <Face key={person.id} line={person} />
      ))}
    </span>
  );
}

function Sum({ entry }: { entry: ActivityEntry }) {
  const { amountCents, currency, received, flow } = entry;
  if (amountCents === null) return <Currency currency={currency} />;
  return (
    <span className="w-sum" data-moved={hasMoved(entry)}>
      <Money cents={amountCents} currency={currency} plus={flow === 'in'} />
      {received && <Money cents={received.amountCents} currency={received.currency} plus />}
    </span>
  );
}

function Caption({ entry }: { entry: ActivityEntry }) {
  const { lang } = useLocale();
  const { words, status } = lineCaption(lang, entry);
  return (
    <>
      <bdi>{words}</bdi> {status && <Status value={entry.status}>{status}</Status>}
    </>
  );
}

function Days({ entries }: { entries: ActivityEntry[] }) {
  const { go } = useWallet();
  const { lang } = useLocale();
  const days: { day: string; entries: ActivityEntry[] }[] = [];
  for (const entry of entries) {
    const day = dayOf(lang, entry.at);
    if (days.at(-1)?.day !== day) days.push({ day, entries: [] });
    days.at(-1)!.entries.push(entry);
  }
  return days.map((group) => (
    <Group key={group.day} title={group.day}>
      {group.entries.map((entry) => (
        <Row
          key={entry.id}
          open={() => go({ name: 'receipt', id: entry.id })}
          title={<bdi>{lineTitle(lang, entry)}</bdi>}
          detail={<Caption entry={entry} />}
          leading={<Mark entry={entry} />}
          side={<Sum entry={entry} />}
        />
      ))}
    </Group>
  ));
}

/** Each currency the customer holds, can exchange, or has used lately. */
function currenciesOf(view: WalletView, chosen?: string) {
  return [
    ...new Set([
      ...view.insights.balanceContext.accounts.map((row) => row.currency),
      ...view.capabilities.swapPairs.flatMap((pair) => [pair.fromCurrency, pair.toCurrency]),
      ...view.activity.flatMap((line) => [line.currency, line.received?.currency]),
      chosen,
    ]),
  ].filter((currency) => currency !== undefined);
}

type Tab = 'all' | 'in' | 'out' | 'split';
const tabOf = ({ kind, flow }: HistoryFilter): Tab =>
  kind === 'split' ? 'split' : flow === 'in' || flow === 'out' ? flow : 'all';

function readFilter(form: HTMLFormElement, tab: Tab): HistoryFilter {
  const data = new FormData(form);
  const kind = field(data, 'kind') as HistoryFilter['kind'];
  const days = [field(data, 'firstDay'), field(data, 'lastDay')];
  const [firstDay, lastDay] = days.every(Boolean) ? days.sort() : days;
  return {
    flow: tab === 'in' || tab === 'out' ? tab : undefined,
    kind: tab === 'split' ? 'split' : kind === 'split' ? undefined : kind,
    search: field(data, 'search'),
    status: field(data, 'status') as HistoryFilter['status'],
    currency: field(data, 'currency'),
    firstDay,
    lastDay,
  };
}

function Filters({
  filter,
  change,
}: {
  filter: HistoryFilter;
  change: (filter: HistoryFilter) => void;
}) {
  const { app, api, task, view } = useWallet();
  const { t, lang } = useLocale();
  const { nearby, statuses, flows, columns, ...text } = activityText[lang];
  const kinds = { ...text.kinds, nearby };
  const { search, kind, status, currency, firstDay, lastDay } = filter;
  const tab = tabOf(filter);
  const tabs: Record<Tab, string> = {
    all: t('all'),
    in: flows.in,
    out: flows.out,
    split: t('splits'),
  };
  const chosen = [
    search && '“' + search + '”',
    kind && kind !== 'split' && kinds[kind],
    status && statuses[status],
    currency,
    firstDay && t('reportStart') + ' ' + pickedDay(lang, firstDay),
    lastDay && t('reportEnd') + ' ' + pickedDay(lang, lastDay),
  ].filter(Boolean);
  return (
    <form
      key={JSON.stringify(filter)}
      className="w-form"
      role="search"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        change(readFilter(event.currentTarget, tab));
      }}
    >
      <div className="w-segment" role="group" aria-label={t('activity')}>
        {(['all', 'in', 'out', 'split'] as const).map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === tab}
            onClick={(event) => change(readFilter(event.currentTarget.form!, id))}
          >
            {tabs[id]}
          </button>
        ))}
      </div>
      <details className="w-filters">
        <summary>
          <bdi>{chosen.join(' · ') || t('filters')}</bdi>
        </summary>
        <label>
          {t('search')}
          <input
            type="search"
            name="search"
            placeholder={t('historySearch')}
            maxLength={100}
            defaultValue={search}
          />
        </label>
        <label>
          {columns.type}
          <select name="kind" defaultValue={kind}>
            <option value="">{t('all')}</option>
            {Object.entries(kinds).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {columns.status}
          <select name="status" defaultValue={status}>
            <option value="">{t('all')}</option>
            {Object.entries(statuses).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {columns.currency}
          <select name="currency" defaultValue={currency}>
            <option value="">{t('all')}</option>
            {currenciesOf(view, currency).map((code) => (
              <option key={code}>{code}</option>
            ))}
          </select>
        </label>
        <fieldset className="w-report-dates">
          <label>
            {t('reportStart')}
            <input name="firstDay" type="date" max="9999-12-31" defaultValue={firstDay} />
          </label>
          <label>
            {t('reportEnd')}
            <input name="lastDay" type="date" max="9999-12-31" defaultValue={lastDay} />
          </label>
        </fieldset>
        <Action type="submit">{t('showResults')}</Action>
        {app ? (
          <Action
            subtle
            onClick={(event) => {
              const chosen = readFilter(event.currentTarget.form!, tab);
              void task(async () =>
                app.tell({ type: 'history', csv: await api.historyTable(chosen) })
              );
            }}
          >
            {t('exportHistory')}
          </Action>
        ) : (
          <a
            className="w-secondary"
            href={historyFile(lang, filter)}
            download
            onClick={(event) => {
              const form = event.currentTarget.closest('form')!;
              event.currentTarget.href = historyFile(lang, readFilter(form, tab));
            }}
          >
            {t('exportHistory')}
          </a>
        )}
        <p>{t('exportHint')}</p>
      </details>
      {chosen.length > 0 && (
        <Action subtle onClick={() => change({})}>
          {t('clearFilters')}
        </Action>
      )}
    </form>
  );
}

export function Activity({ screen }: { screen: Extract<Screen, { name: 'activity' }> }) {
  const { view, api, go } = useWallet();
  const { t } = useLocale();
  const { filter, pages } = screen;
  const cursor = pages?.at(-1);
  const query = useMemo(
    () => (cursor || filter ? { ...filter, cursor } : undefined),
    [cursor, filter]
  );
  const { page, feedback, refreshing } = useWalletPage(api.page, query);
  const current = query ? page : view;
  const entries = current?.activity ?? [];
  const waiting =
    view.requests.length +
    view.approvals.filter((a) => actionable(a) || a.status === 'submitted').length;
  function change(next: HistoryFilter) {
    const used = Object.values(next).some(Boolean);
    go({ name: 'activity', filter: used ? next : undefined }, true);
  }
  return (
    <>
      <Group>
        <Row
          open={() => go({ name: 'approvals' })}
          title={t('approvals')}
          leading={<Icon name="shield" />}
          side={waiting || null}
        />
        <Row open={() => go({ name: 'links' })} title={t('links')} leading={<Icon name="chat" />} />
      </Group>
      {(view.activity.length > 0 || filter) && <Filters filter={filter ?? {}} change={change} />}
      {feedback ??
        (entries.length ? (
          <Days entries={entries} />
        ) : (
          <Blank>
            {t(current?.nextCursor ? 'keepLooking' : filter ? 'noMatches' : 'noActivity')}
          </Blank>
        ))}
      <PageControls
        pages={pages}
        next={current?.nextCursor}
        disabled={refreshing}
        change={(pages) => go({ name: 'activity', pages, filter }, true)}
      />
    </>
  );
}

/** What other people have asked this customer for. */
export function RequestsToPay() {
  const { view, go } = useWallet();
  const { t, lang } = useLocale();
  if (!view.requests.length) return null;
  return (
    <Group title={t('toPay')}>
      {view.requests.map((line) => (
        <Row
          key={line.id}
          open={() => payRequest(go, line)}
          title={<bdi>{line.party ?? lineTitle(lang, line)}</bdi>}
          detail={<bdi>{line.group?.title ?? line.note ?? when(lang, line.at)}</bdi>}
          leading={<Icon name="send" />}
          side={<Money cents={Math.abs(line.amountCents ?? 0)} currency={line.currency} />}
        />
      ))}
    </Group>
  );
}

function payRequest(go: (screen: Screen) => void, { next }: ActivityLine) {
  if (next?.kind === 'pay')
    go({ name: 'payment', incoming: { kind: 'payment_request', id: next.id } });
}

function Next({ line }: { line: ActivityLine }) {
  const { app, view, go } = useWallet();
  const { t } = useLocale();
  const { next, group, status } = line;
  const link = next?.kind === 'link' && view.links.find((row) => row.id === next.id);
  if (link) return <LinkActions link={link} />;
  if (app && group && next?.kind !== 'approval' && status === 'waiting')
    return (
      <Action onClick={() => app.tell({ type: 'split', splitId: group.id })}>
        {t('openTable')}
      </Action>
    );
  switch (next?.kind) {
    case 'pay':
      return <Action onClick={() => payRequest(go, line)}>{t('pay')}</Action>;
    case 'approval':
      return <Action onClick={() => go({ name: 'approval', id: next.id })}>{t('review')}</Action>;
    case 'charge':
      return (
        <Action subtle onClick={() => go({ name: 'chargeDetails', id: next.id })}>
          {t('seeCharge')}
        </Action>
      );
    case 'cash':
      return (
        <Action subtle onClick={() => go({ name: 'cashDetails', id: next.id })}>
          {t('seeCash')}
        </Action>
      );
    default:
      return null;
  }
}

function People({ people }: { people: ActivityLine[] }) {
  const { t, lang } = useLocale();
  return (
    <Group>
      {people.map((person) => (
        <Row
          key={person.id}
          leading={<Face line={person} />}
          title={<bdi>{person.party ?? lineTitle(lang, person)}</bdi>}
          detail={
            <>
              {person.status === 'completed' ? (
                fill(t('paidOn'), when(lang, person.at))
              ) : (
                <Status value={person.status}>{statusText(lang, person)}</Status>
              )}
              <br />
              <bdi dir="ltr">{person.reference}</bdi>
            </>
          }
          side={<Sum entry={person} />}
        />
      ))}
    </Group>
  );
}

function Facts({ entry }: { entry: ActivityEntry }) {
  const { t, description, lang } = useLocale();
  const { columns, kinds, nearby, waitingForYou } = activityText[lang];
  const { currency, received, rate, feeCents, status, party, note } = entry;
  const arrives = status === 'completed' || status === 'waiting';
  const exact = waitsForMe(entry) ? waitingForYou : description(entry.state);
  const settled = statusText(lang, entry);
  const plain = [settled, t('open'), t('unavailableStatus')];
  return (
    <Group>
      <Row
        title={columns.status}
        detail={status !== 'completed' && !plain.includes(exact) && exact}
        side={<Status value={status}>{settled}</Status>}
      />
      <Row title={columns.type} side={kinds[entry.kind] + (entry.nearby ? ' · ' + nearby : '')} />
      {party && <Row title={columns.party} side={<bdi>{party}</bdi>} />}
      <Row title={columns.date} side={when(lang, entry.at)} />
      <Row
        title={t('currency')}
        side={
          <span className="w-receipt-currency">
            <bdi>{currency}</bdi>
            <Flag currency={currency} />
          </span>
        }
      />
      {received && arrives && (
        <Row
          title={t('target')}
          side={<Money cents={received.amountCents} currency={received.currency} />}
        />
      )}
      {rate && received && (
        <Row
          title={t('exchangeRate')}
          side={
            <bdi dir="ltr">{`1 ${currency} = ${formatQuoteAmount(rate, lang)} ${received.currency}`}</bdi>
          }
        />
      )}
      {!!feeCents && <Row title={t('fee')} side={<Money cents={feeCents} currency={currency} />} />}
      {note && <Row title={columns.note} detail={<bdi>{note}</bdi>} />}
      <ReceiptDelivery value={entry.receiptDelivery} />
      <Row title={columns.reference} side={<bdi dir="ltr">{entry.reference}</bdi>} />
      <Copy value={entry.reference} label={t('copyReference')} />
    </Group>
  );
}

export function Receipt({ id }: { id: string }) {
  const { view, api, tab } = useWallet();
  const { t, lang } = useLocale();
  const newest = view.activity.find((row) => row.id === id);
  const query = useMemo(() => (newest ? undefined : { id }), [id, newest]);
  const { page, feedback, refreshing } = useWalletPage(api.page, query);
  if (refreshing) return <p role="status">{t('working')}</p>;
  const entry = newest ?? page?.activity[0];
  if (!entry)
    return (
      <>
        {feedback}
        <Action subtle onClick={() => tab('activity')}>
          {t('activity')}
        </Action>
      </>
    );
  const { amountCents, currency, people } = entry;
  const url = toWalletUrl(entry.receiptUrl, location.origin, true);
  const asked = people?.reduce((sum, person) => sum + (person.amountCents ?? 0), 0) ?? 0;
  return (
    <>
      <div className="w-hero w-receipt">
        <Banknote key={currency} currency={currency} />
        <Mark entry={entry} />
        {amountCents === null ? (
          <Currency currency={currency} />
        ) : (
          <Money code={false} cents={Math.abs(amountCents)} currency={currency} />
        )}
        {people && hasMoved(entry) && (
          <span>{fill(t('backOf'), isolateLtr(money(lang, asked, currency), lang))}</span>
        )}
        <bdi>{lineTitle(lang, entry)}</bdi>
      </div>
      {people && <People people={people} />}
      <Facts entry={entry} />
      <Next line={entry} />
      {url && (
        <a className="w-submit" href={url} target="_blank" rel="noopener noreferrer">
          {t('openReceipt')} <Icon name="send" />
        </a>
      )}
    </>
  );
}
