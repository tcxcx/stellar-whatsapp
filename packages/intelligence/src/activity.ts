import type {
  ActivityEntry,
  ActivityFilter,
  ActivityLine,
  ActivityPage,
  ActivityQuery,
} from '@stellar-whatsapp/activity';
import type {
  HarnessStore,
  WalletHistoryQuery,
  WalletHistoryRow,
  WalletHistorySource,
} from '@stellar-whatsapp/db';
import { z } from 'zod';
import { activityLine, referenceFor } from './activity-lines';
import { requestGroups, type RequestGroup, type RequestGroups } from './request-groups';
import { cursorId, encodeCursor, pageCursor } from './wallet-history';

export interface ActivityContext {
  readonly store: HarnessStore;
  readonly wallet: {
    readonly customerId: string;
    readonly workspaceId: string;
    readonly whatsappUserId?: string | null;
  };
  readonly now: Date;
  readonly groups?: RequestGroups;
  /** People this customer saved. A line addressed to one of their numbers carries the name. */
  readonly contacts?: readonly { readonly name: string; readonly phone: string }[];
}

const pageSize = 25;
const batchSize = 100;
const exportBatchSize = 500;
/** A narrow search stops after this many records and hands back a cursor to go on from. */
const scanLimit = 1000;
const cursorShape = z.strictObject({ id: cursorId, atMs: z.number().int().nonnegative() });

const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function matches(filter: ActivityFilter, line: ActivityLine) {
  const { search, kind, status, flow, currency } = filter;
  if (kind && (kind === 'nearby' ? !line.nearby : line.kind !== kind)) return false;
  if (status && line.status !== status) return false;
  if (flow && line.flow !== flow) return false;
  if (currency && line.currency !== currency && line.received?.currency !== currency) return false;
  if (!search) return true;
  const wanted = fold(search);
  return [
    line.title,
    line.party,
    line.note,
    line.group?.title,
    line.reference,
    referenceFor(line.id),
  ].some((text) => text && fold(text).includes(wanted));
}

function reader({ store, wallet, now, groups = requestGroups, contacts = [] }: ActivityContext) {
  const { customerId, workspaceId, whatsappUserId } = wallet;
  const phone = /^\+?([1-9]\d{6,14})$/.exec(whatsappUserId ?? '')?.[1] ?? null;
  const names = new Map(contacts.map((saved) => ['+' + saved.phone.replace('+', ''), saved.name]));
  const read = (query: Pick<WalletHistoryQuery, 'limit' | 'ids' | 'after' | 'sources'>) =>
    store.listWalletHistory({ customerId, workspaceId, phone, ...query });
  const lineOf = (row: WalletHistoryRow, group?: RequestGroup): ActivityLine | null => {
    const found = activityLine(row, { customerId, now });
    if (!found) return null;
    const line = { ...found, party: (found.party && names.get(found.party)) ?? found.party };
    if (!group) return line;
    const { kind, id, title } = group;
    return { ...line, kind: 'split', title, group: { kind, id, title } };
  };
  const groupsOf = (rows: readonly WalletHistoryRow[]) => {
    const requests = rows.flatMap((row) =>
      row.source === 'link' && row.link.kind === 'payment_request' ? [row.link.id] : []
    );
    return requests.length ? groups(store, requests) : new Map<string, RequestGroup>();
  };
  const groupOf = (row: WalletHistoryRow, found: ReadonlyMap<string, RequestGroup>) =>
    row.source === 'link' ? found.get(row.link.id) : undefined;

  return {
    read,
    async lines(rows: readonly WalletHistoryRow[]) {
      const found = await groupsOf(rows);
      return rows.map((row) => lineOf(row, groupOf(row, found)));
    },
    /** Tells a group once, with everyone's share inside: on its newest row, or on any row chosen by id. */
    async entries(rows: readonly WalletHistoryRow[], on: { until?: number; chosen?: true }) {
      const found = await groupsOf(rows);
      const ids = [...new Set([...found.values()].flatMap((group) => group.requestIds))].map(
        (id) => 'link:' + id
      );
      const members = ids.length ? await read({ ids, limit: ids.length }) : [];
      return rows.map((row): ActivityEntry | null => {
        const group = groupOf(row, found);
        const line = lineOf(row, group);
        if (!line || !group || line.flow === 'out') return line;
        const people = members
          .filter((member) => group.requestIds.includes(member.id.slice('link:'.length)))
          .flatMap((member) => lineOf(member, group) ?? []);
        const newest = people.find((person) => Date.parse(person.at) < (on.until ?? Infinity));
        if (!newest || (!on.chosen && newest.id !== row.id)) return null;
        const paid = people.filter((person) => person.status === 'completed');
        const waiting = people.some((person) => person.status === 'waiting');
        return {
          ...newest,
          status: waiting ? 'waiting' : paid.length ? 'completed' : newest.status,
          state: waiting ? 'open' : paid.length ? 'claimed' : newest.state,
          amountCents: (paid.length ? paid : people).reduce(
            (sum, person) => sum + (person.amountCents ?? 0),
            0
          ),
          party: null,
          reference: group.id,
          receiptDelivery: undefined,
          receiptUrl: undefined,
          next: undefined,
          people,
        };
      });
    },
  };
}

type Reader = ReturnType<typeof reader>;

async function* scan<T>(
  history: Reader,
  show: (rows: readonly WalletHistoryRow[]) => Promise<readonly T[]>,
  options: {
    filter: ActivityFilter;
    limit: number;
    after?: WalletHistoryQuery['after'];
    sources?: readonly WalletHistorySource[];
  }
) {
  const { filter, limit, sources } = options;
  const from = filter.from ? Date.parse(filter.from) : -Infinity;
  const until = filter.to ? { atMs: Date.parse(filter.to), id: '' } : undefined;
  let after = options.after && until && options.after.atMs >= until.atMs ? until : options.after;
  after ??= until;
  for (;;) {
    const rows = await history.read({ after, limit, sources });
    const wanted = rows.filter((row) => row.atMs >= from);
    const shown = await show(wanted);
    yield wanted.map((row, index) => ({ row, item: shown[index]! }));
    if (wanted.length < limit) return;
    after = rows.at(-1);
  }
}

/** One page of the wallet's history, or null when the cursor is not one of ours. */
export async function walletActivity(
  ctx: ActivityContext,
  query: ActivityQuery = {}
): Promise<ActivityPage | null> {
  const history = reader(ctx);
  if ('id' in query) {
    const rows = await history.read({ ids: [query.id], limit: 1 });
    const entries = await history.entries(rows, { chosen: true });
    return { activity: entries.filter((entry) => entry !== null), nextCursor: null };
  }
  const { cursor, ...filter } = query;
  const start = pageCursor(cursor, cursorShape);
  if (start === null) return null;
  const activity: ActivityEntry[] = [];
  const page = (last: WalletHistoryRow | typeof start) => ({
    activity,
    nextCursor: last ? encodeCursor({ id: last.id, atMs: last.atMs }) : null,
  });
  let last: WalletHistoryRow | typeof start = start;
  let scanned = 0;
  const until = filter.to ? Date.parse(filter.to) : undefined;
  for await (const batch of scan(history, (rows) => history.entries(rows, { until }), {
    filter,
    after: start,
    limit: batchSize,
  }))
    for (const { row, item } of batch) {
      if (item && [item, ...(item.people ?? [])].some((line) => matches(filter, line))) {
        if (activity.length === pageSize) return page(last);
        activity.push(item);
      }
      last = row;
      if (++scanned === scanLimit) return page(last);
    }
  return page(undefined);
}

/** Requests sent to this customer's own number that they can still pay, newest first. */
export async function requestsToPay(ctx: ActivityContext) {
  const history = reader(ctx);
  const open: ActivityLine[] = [];
  let scanned = 0;
  for await (const batch of scan(history, history.lines, {
    filter: {},
    sources: ['link'],
    limit: batchSize,
  })) {
    open.push(...batch.flatMap(({ item }) => (item?.next?.kind === 'pay' ? [item] : [])));
    if ((scanned += batch.length) >= scanLimit) break;
  }
  return open;
}

/** Every record the filter finds, in batches, for a file that can be longer than memory. */
export async function* walletRecords(ctx: ActivityContext, filter: ActivityFilter) {
  const history = reader(ctx);
  for await (const batch of scan(history, history.lines, { filter, limit: exportBatchSize }))
    yield batch.flatMap(({ item }) => (item && matches(filter, item) ? [item] : []));
}
