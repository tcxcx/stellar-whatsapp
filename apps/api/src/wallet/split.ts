import { hashSecretToken, type CustomerWalletRecord } from '@stellar-whatsapp/db';
import { whatsappNumber } from '@stellar-whatsapp/i18n';
import { partsOf, type PreparedSplit } from '@stellar-whatsapp/intelligence';
import {
  MAX_SEATS,
  sharesOf,
  splitReply,
  splitsReply,
  TABLE_SECONDS,
  type Bill,
  type GuestView,
  type HostView,
  type Picks,
  type Seat,
  type SplitCommand,
  type SplitView,
} from '@stellar-whatsapp/nearby';
import { addressedPhone } from '../approval/claims';
import { customersAtTable } from '../wallet-events';
import { generateRandomTokenHex, walletStatement } from '../wallet-session';
import type { WalletContext } from './context';
import { drawNumbers, letGoLeadMs } from './nearby';
import { WalletFailure } from './operations';
import {
  askedWords,
  chatLink,
  forwardCard,
  invitation,
  inviteCode,
  nameOf,
  paidWords,
  personalMessage,
  requestLink,
  shareCard,
} from './split-copy';

/** Someone who comes from an invitation can sit down before they have a wallet. */
type Person = Pick<
  CustomerWalletRecord,
  'customerId' | 'whatsappUserId' | 'displayName' | 'locale'
> &
  Partial<Pick<CustomerWalletRecord, 'createdAt' | 'stellarNetwork'>>;
export interface TableContext extends Pick<
  WalletContext,
  'db' | 'store' | 'now' | 'origin' | 'send' | 'changed'
> {
  wallet: Person;
  env: Pick<WalletContext['env'], 'PASILLO_WHATSAPP_NUMBER'>;
}
/** Someone with a wallet, wherever they approved from. */
export type HostContext = TableContext & Pick<WalletContext, 'wallet'>;

type Mode = NonNullable<HostView['mode']>;
type SplitRow = {
  id: string;
  host_customer_id: string;
  bill_json: string;
  beacon: string;
  invite_code: string;
  number: number;
  choices_json: string;
  picks_json: string;
  table_ends_at: number;
  created_at: number;
  host_locale: string | null;
} & (
  | { state: 'gathering'; mode: null }
  | { state: 'requested'; mode: Mode }
  | { state: 'closed'; mode: Mode | null }
);
interface SeatRow {
  id: string;
  split_id: string;
  phone: string;
  name: string;
  via: Seat['via'];
  state: 'matching' | 'seated' | 'refused' | 'left' | 'removed';
  share_cents: number | null;
  request_id: string | null;
  paid_in_cash: 0 | 1;
  let_go_at: number | null;
  told_at: number | null;
  newcomer_id: string | null;
  link_status: string | null;
  link_expires_at: string | null;
}
interface Table {
  row: SplitRow;
  bill: Bill;
  seats: SeatRow[];
  /** The caller's own seat. A table where they have none is never loaded. */
  mine: SeatRow;
}
type Statement = ReturnType<typeof walletStatement>;
type Results<T> = { results: T[] };

const dayMs = 24 * 60 * 60 * 1000;
const requestMs = 3 * dayMs;
/** A bill nobody was ever asked to pay is forgotten, with the phone numbers that joined it. */
const neverAskedMs = 7 * dayMs;
const listLimit = 20;
/** Meta closes a chat a day after the last message. The minute covers the way there. */
const chatOpenMs = dayMs - 60_000;
/** Enough for anyone who eats out, and too few to pester someone with. */
const toldADay = 5;

/** One answer for unknown, expired and foreign tables, so a caller cannot probe them. */
const unavailable = () => new WalletFailure('SPLIT_UNAVAILABLE', 404);
/** What the caller was looking at has moved on. Reading it again shows how. */
const changed = () => new WalletFailure('SPLIT_CHANGED');

const isSeated = ({ state }: SeatRow) => state === 'seated';
const isGathering = ({ state, table_ends_at }: SplitRow, now: number) =>
  state === 'gathering' && table_ends_at > now;

async function loadTables(ctx: TableContext, ids: readonly string[]): Promise<Table[]> {
  const { db, wallet } = ctx;
  const wanted = JSON.stringify(ids);
  const [splits, seats] = (await db.batch([
    walletStatement(
      db,
      `SELECT splits.*,host.locale AS host_locale FROM splits
       LEFT JOIN customer_wallets host ON host.customer_id=splits.host_customer_id
       WHERE splits.id IN (SELECT value FROM json_each(?))`,
      wanted
    ),
    walletStatement(
      db,
      `SELECT seat.*,link.status AS link_status,link.expires_at AS link_expires_at
       FROM split_seats seat LEFT JOIN claimable_payment_links link ON link.id=seat.request_id
       WHERE seat.split_id IN (SELECT value FROM json_each(?)) ORDER BY seat.position`,
      wanted
    ),
  ])) as [Results<SplitRow>, Results<SeatRow>];
  const phone = addressedPhone(wallet.whatsappUserId);
  return ids.flatMap((id) => {
    const row = splits.results.find((split) => split.id === id);
    const table = seats.results.filter((seat) => seat.split_id === id);
    const mine = table.find((seat) =>
      row?.host_customer_id === wallet.customerId
        ? seat.via === 'host'
        : seat.via !== 'host' && seat.phone === phone
    );
    return row && mine ? [{ row, mine, seats: table, bill: JSON.parse(row.bill_json) }] : [];
  });
}

/** The first phone to see a confirmed payment picks its moment, and every other is given that one. */
async function chooseLetGo({ db, now }: TableContext, tables: readonly Table[]) {
  const landed = tables
    .flatMap(({ seats }) => seats)
    .filter((seat) => seat.link_status === 'claimed' && seat.let_go_at === null);
  if (!landed.length) return;
  const { results } = (await walletStatement(
    db,
    `UPDATE split_seats SET let_go_at=COALESCE(let_go_at,?)
     WHERE id IN (SELECT value FROM json_each(?)) RETURNING id,let_go_at`,
    now.getTime() + letGoLeadMs,
    JSON.stringify(landed.map(({ id }) => id))
  ).all()) as Results<Pick<SeatRow, 'id' | 'let_go_at'>>;
  for (const seat of landed)
    seat.let_go_at = results.find(({ id }) => id === seat.id)?.let_go_at ?? null;
}

async function findTable(ctx: TableContext, id: string) {
  const [table] = await loadTables(ctx, [id]);
  if (!table) throw unavailable();
  return table;
}

async function findHosted(ctx: WalletContext, id: string) {
  const table = await findTable(ctx, id);
  if (table.mine.via !== 'host') throw unavailable();
  return table;
}

/** Nothing here records a payment. The request says whether one was made. */
function seatState(seat: SeatRow, now: Date): Seat['state'] {
  if (seat.paid_in_cash) return 'cash';
  if (!seat.request_id) return 'seated';
  if (seat.link_status === 'claimed') return 'paid';
  if (seat.link_status === 'paying') return 'submitted';
  return seat.link_status === 'open' && seat.link_expires_at! > now.toISOString()
    ? 'asked'
    : 'stopped';
}

/** Someone who was asked and has not heard it from Pasillo. */
const isUntold = (seat: SeatRow, now: Date) =>
  seat.told_at === null && seatState(seat, now) === 'asked';

function describe(ctx: TableContext, { row, bill, seats, mine }: Table): SplitView {
  const { now, origin, wallet } = ctx;
  const picks = JSON.parse(row.picks_json) as Picks;
  const seated = seats.filter(isSeated);
  const seatView = (seat: SeatRow): Seat => {
    const state = seatState(seat, now);
    return {
      seatId: seat.id,
      name: seat.name,
      phoneEnding: seat.phone.slice(-2),
      via: seat.via,
      isYou: seat.id === mine.id,
      isNew: seat.newcomer_id !== null,
      state,
      shareCents: seat.share_cents,
      letGoAt:
        state === 'paid' && seat.let_go_at !== null ? new Date(seat.let_go_at).toISOString() : null,
    };
  };
  const isSquare = (seat: SeatRow) =>
    seat.via === 'host' ||
    seat.share_cents === 0 ||
    ['paid', 'cash'].includes(seatState(seat, now));
  const state = row.state === 'requested' && seated.every(isSquare) ? 'closed' : row.state;
  const gathering = isGathering(row, now.getTime());
  const base = {
    splitId: row.id,
    title: bill.title,
    currency: bill.currency,
    totalCents: bill.totalCents,
    createdAt: new Date(row.created_at).toISOString(),
  };
  if (mine.via === 'host') {
    const pasillo = whatsappNumber(ctx.env.PASILLO_WHATSAPP_NUMBER);
    const messageUrl = ({ name, phone, via, share_cents: cents, request_id: id }: SeatRow) =>
      chatLink(
        // The host sees two digits of a number they did not type, so WhatsApp asks who it is for.
        via === 'contact' ? phone : '',
        personalMessage({ ...bill, name, cents: cents! }, requestLink(origin, id!), wallet.locale)
      );
    return {
      ...base,
      role: 'host',
      state,
      bill,
      mode: row.mode,
      picks,
      seats: seated.map((seat) => ({
        ...seatView(seat),
        messageUrl: isUntold(seat, now) ? messageUrl(seat) : null,
      })),
      table:
        gathering && seated.length < MAX_SEATS
          ? {
              beacon: row.beacon,
              number: row.number,
              inviteUrl: pasillo && chatLink(pasillo, invitation(row.invite_code)),
              expiresAt: new Date(row.table_ends_at).toISOString(),
            }
          : null,
    };
  }
  const host = seats.find(({ via }) => via === 'host')!;
  const matching = mine.state === 'matching' && gathering;
  const seat = isSeated(mine) ? seatView(mine) : null;
  const everyone = seated.map(({ id }) => id);
  return {
    ...base,
    role: 'guest',
    state: matching ? 'matching' : !seat ? 'closed' : state === 'gathering' ? 'seated' : state,
    host: { name: host.name, phoneEnding: host.phone.slice(-2) },
    choices: matching ? JSON.parse(row.choices_json) : null,
    seat,
    items:
      seat && row.mode === 'items'
        ? bill.items.flatMap((item) => {
            if (!picks[item.id]?.includes(mine.id)) return [];
            const line = { items: [item], totalCents: item.cents };
            const { shares } = sharesOf(line, 'items', picks, everyone);
            return [{ name: item.name, cents: shares[mine.id]! }];
          })
        : [],
    requestId: seat?.state === 'asked' ? mine.request_id : null,
  };
}

type Waker = Pick<TableContext, 'db' | 'changed'>;

async function wake({ db, changed }: Waker, splitIds: string[], removedSeatId?: string) {
  for (const customerId of await customersAtTable(db, 'split_id', splitIds, removedSeatId))
    changed(customerId);
}

/**
 * Every change is one guarded statement, with the writes that follow from it in the same
 * transaction. False means the guard did not hold, because the table moved on first.
 */
async function change(
  ctx: Waker,
  splitId: string,
  statements: [Statement, ...Statement[]],
  removedSeatId?: string
) {
  const [first] = (await ctx.db.batch(statements)) as Results<unknown>[];
  if (!first!.results.length) return false;
  await wake(ctx, [splitId], removedSeatId);
  return true;
}

async function open({ db, wallet, now }: WalletContext, bill: Bill) {
  const phone = addressedPhone(wallet.whatsappUserId);
  if (!phone) throw new WalletFailure('WALLET_NOT_LINKED', 403);
  const at = now.getTime();
  const id = 'sp_' + crypto.randomUUID();
  const written = JSON.stringify(bill);
  const { number, choices } = drawNumbers();
  const neverAsked = 'SELECT id FROM splits WHERE mode IS NULL AND created_at<?';
  // Opening the same bill again gives the table already open for it, so a repeated tap makes one.
  const already = `FROM splits WHERE host_customer_id=? AND bill_json=? AND state='gathering' AND table_ends_at>?`;
  const results = (await db.batch([
    walletStatement(
      db,
      `DELETE FROM split_seats WHERE newcomer_id IS NULL AND split_id IN (${neverAsked})`,
      at - neverAskedMs
    ),
    walletStatement(
      db,
      `DELETE FROM splits WHERE id IN (${neverAsked})
       AND NOT EXISTS (SELECT 1 FROM split_seats WHERE split_id=splits.id)`,
      at - neverAskedMs
    ),
    // The beacon and the code are stored readable because the host gives them out.
    walletStatement(
      db,
      `INSERT INTO splits(id,host_customer_id,bill_json,beacon,invite_code,number,choices_json,state,table_ends_at,created_at)
       SELECT ?,?,?,?,?,?,?,'gathering',?,? WHERE NOT EXISTS (SELECT 1 ${already})`,
      id,
      wallet.customerId,
      written,
      generateRandomTokenHex(12),
      inviteCode(),
      number,
      JSON.stringify(choices),
      at + TABLE_SECONDS * 1000,
      at,
      wallet.customerId,
      written,
      at
    ),
    walletStatement(
      db,
      `INSERT INTO split_seats(id,split_id,position,phone,name,via,state,joined_at)
       SELECT ?,id,0,?,?,'host','seated',? FROM splits WHERE id=?`,
      'st_' + crypto.randomUUID(),
      phone,
      nameOf(wallet.displayName, phone),
      at,
      id
    ),
    walletStatement(db, `SELECT id ${already}`, wallet.customerId, written, at),
  ])) as Results<{ id: string }>[];
  return results.at(-1)!.results[0]!.id;
}

const seatsTaken = (splitId: string) =>
  `(SELECT COUNT(*) FROM split_seats taken WHERE taken.split_id=${splitId} AND taken.state='seated')`;
const nextPosition = (splitId: string) =>
  `(SELECT MAX(taken.position)+1 FROM split_seats taken WHERE taken.split_id=${splitId})`;

/**
 * Remembers the one table that brought someone their wallet. It has to be opened after the table was,
 * and typing in the number of someone who already had one brings nobody.
 */
function rememberNewcomer(
  { db }: Waker,
  {
    customerId,
    whatsappUserId,
    createdAt,
  }: Pick<CustomerWalletRecord, 'customerId' | 'whatsappUserId' | 'createdAt'>
) {
  const openedAt = Date.parse(createdAt);
  return walletStatement(
    db,
    `UPDATE split_seats SET newcomer_id=? WHERE id=(
       SELECT seat.id FROM split_seats seat JOIN splits ON splits.id=seat.split_id
       WHERE seat.phone=? AND seat.state='seated' AND seat.via<>'host' AND splits.created_at<=?
       AND (seat.via<>'contact' OR seat.joined_at<=?) ORDER BY seat.joined_at DESC LIMIT 1
     ) AND NOT EXISTS (SELECT 1 FROM split_seats WHERE newcomer_id=?)
     AND NOT EXISTS (SELECT 1 FROM referrals WHERE referred_customer_id=?) RETURNING split_id`,
    customerId,
    addressedPhone(whatsappUserId),
    openedAt,
    openedAt,
    customerId,
    customerId
  );
}

/** Someone opened a wallet. When a table brought them, everyone there sees that they are in. */
export async function walletOpened(ctx: Waker, wallet: CustomerWalletRecord) {
  const { results } = (await rememberNewcomer(ctx, wallet).all()) as Results<
    Pick<SeatRow, 'split_id'>
  >;
  await wake(
    ctx,
    results.map(({ split_id }) => split_id)
  );
}

/** Someone whose number was seen or guessed against must not be able to use it a second time. */
function drawAgain({ db }: Waker, row: SplitRow, seatId: string) {
  const { number, choices } = drawNumbers(JSON.parse(row.choices_json));
  return walletStatement(
    db,
    `UPDATE splits SET number=?,choices_json=? WHERE id=? AND number=?
     AND EXISTS (SELECT 1 FROM split_seats WHERE id=? AND state IN ('refused','removed'))`,
    number,
    JSON.stringify(choices),
    row.id,
    row.number,
    seatId
  );
}

/** The table a beacon or a code belongs to, unless this person's wallet could never pay there. */
async function findInvited(
  { db, wallet, store }: TableContext,
  key: 'beacon' | 'invite_code',
  secret: string
) {
  const phone = addressedPhone(wallet.whatsappUserId);
  const found = (await walletStatement(
    db,
    `SELECT id,host_customer_id FROM splits WHERE ${key}=?`,
    secret
  ).first()) as Pick<SplitRow, 'id' | 'host_customer_id'> | null;
  const host = found && (await store.getCustomerWallet(found.host_customer_id));
  if (!phone || !host?.stellarDeployed) return null;
  const { stellarNetwork: network, customerId, locale } = host;
  if ((wallet.stellarNetwork ?? network) !== network) return null;
  return { id: found!.id, phone, isOwn: customerId === wallet.customerId, hostLocale: locale };
}

async function join(ctx: WalletContext, beacon: string) {
  const { db, wallet } = ctx;
  const now = ctx.now.getTime();
  const found = await findInvited(ctx, 'beacon', beacon);
  if (!found || found.isOwn) throw unavailable();
  await walletStatement(
    db,
    // Someone the host removed can come back this way, because the number was drawn again.
    `INSERT INTO split_seats(id,split_id,phone,name,via,state,joined_at)
     SELECT ?,id,?,?,'nearby','matching',? FROM splits
     WHERE id=? AND state='gathering' AND table_ends_at>?
     ON CONFLICT(split_id,phone) DO UPDATE
     SET position=NULL,name=excluded.name,via='nearby',state='matching',joined_at=excluded.joined_at
     WHERE split_seats.state IN ('left','removed')`,
    'st_' + crypto.randomUUID(),
    found.phone,
    nameOf(wallet.displayName, found.phone),
    now,
    found.id,
    now
  ).run();
  return found.id;
}

async function confirm(ctx: WalletContext, id: string, guess: number | null) {
  const { mine, row } = await findTable(ctx, id);
  if (mine.via === 'host') throw unavailable();
  if (mine.state !== 'matching') return;
  // An answer to numbers that were drawn again since says nothing about the ones there now.
  if (guess !== null && !(JSON.parse(row.choices_json) as number[]).includes(guess)) return;
  const answer = guess === null ? 'left' : guess === row.number ? 'seated' : 'refused';
  const now = ctx.now.getTime();
  const answered = await change(ctx, id, [
    walletStatement(
      ctx.db,
      `UPDATE split_seats SET state=?,joined_at=?,position=${nextPosition('split_seats.split_id')}
       WHERE id=? AND state='matching' AND (?<>'seated' OR ${seatsTaken('split_seats.split_id')}<?)
       AND EXISTS (SELECT 1 FROM splits WHERE id=split_id AND state='gathering' AND table_ends_at>? AND number=?)
       RETURNING id`,
      answer,
      now,
      mine.id,
      answer,
      MAX_SEATS,
      now,
      row.number
    ),
    drawAgain(ctx, row, mine.id),
    rememberNewcomer(ctx, ctx.wallet),
  ]);
  if (answered || answer !== 'seated') return;
  const after = await findTable(ctx, id);
  if (after.mine.state === 'matching' && after.seats.filter(isSeated).length >= MAX_SEATS)
    throw new WalletFailure('TABLE_FULL');
}

/** A guest's table, with the language of whoever opened it for guests who have not chosen theirs. */
type Seated = { view: GuestView; hostLocale: string | null };
type NotSeated = { view: null; why: 'closed' | 'full' | 'own'; hostLocale?: string | null };

/**
 * Seats whoever sends a table's code to Pasillo. Someone gave them that code, so they have no number
 * to choose. A table that is not open to them answers like one that never was.
 */
export async function sitDown(ctx: TableContext, code: string): Promise<Seated | NotSeated> {
  const { db, wallet } = ctx;
  const now = ctx.now.getTime();
  const found = await findInvited(ctx, 'invite_code', code);
  if (!found) return { view: null, why: 'closed' };
  const { id, phone, hostLocale } = found;
  if (found.isOwn) return { view: null, why: 'own', hostLocale };
  const { createdAt } = wallet;
  await change(ctx, id, [
    walletStatement(
      db,
      // The host removed someone for a reason, and the same link must not undo it.
      `INSERT INTO split_seats(id,split_id,position,phone,name,via,state,joined_at)
       SELECT ?,id,${nextPosition('splits.id')},?,?,'link','seated',? FROM splits
       WHERE id=? AND state='gathering' AND table_ends_at>? AND ${seatsTaken('splits.id')}<?
       ON CONFLICT(split_id,phone) DO UPDATE
       SET position=excluded.position,name=excluded.name,via='link',state='seated',joined_at=excluded.joined_at
       WHERE split_seats.state IN ('matching','left','refused') RETURNING id`,
      'st_' + crypto.randomUUID(),
      phone,
      nameOf(wallet.displayName, phone),
      now,
      id,
      now,
      MAX_SEATS
    ),
    ...(createdAt ? [rememberNewcomer(ctx, { ...wallet, createdAt })] : []),
  ]);
  const [table] = await loadTables(ctx, [id]);
  if (table && isSeated(table.mine)) return { view: describe(ctx, table) as GuestView, hostLocale };
  const isFull = await walletStatement(
    db,
    `SELECT id FROM splits WHERE id=? AND state='gathering' AND table_ends_at>?
     AND ${seatsTaken('splits.id')}>=? AND NOT EXISTS (
       SELECT 1 FROM split_seats WHERE split_id=splits.id AND phone=? AND state='removed'
     )`,
    id,
    now,
    MAX_SEATS,
    phone
  ).first();
  return { view: null, why: isFull ? 'full' : 'closed', hostLocale };
}

async function add(ctx: WalletContext, id: string, name: string, phone: string) {
  await findHosted(ctx, id);
  const digits = addressedPhone(phone);
  const added = await change(ctx, id, [
    walletStatement(
      ctx.db,
      `INSERT INTO split_seats(id,split_id,position,phone,name,via,state,joined_at)
       SELECT ?,id,${nextPosition('splits.id')},?,?,'contact','seated',? FROM splits
       WHERE id=? AND state='gathering' AND ${seatsTaken('splits.id')}<?
       ON CONFLICT(split_id,phone) DO UPDATE
       SET position=excluded.position,name=excluded.name,via='contact',state='seated',joined_at=excluded.joined_at
       WHERE split_seats.state<>'seated' RETURNING id`,
      'st_' + crypto.randomUUID(),
      digits,
      name,
      ctx.now.getTime(),
      id,
      MAX_SEATS
    ),
  ]);
  if (added) return;
  const { row, seats } = await findHosted(ctx, id);
  if (seats.some((seat) => seat.phone === digits && isSeated(seat))) return;
  throw row.state === 'gathering' ? new WalletFailure('TABLE_FULL') : changed();
}

async function remove(ctx: WalletContext, id: string, seatId: string) {
  const { mine, row, seats } = await findTable(ctx, id);
  const hosting = mine.via === 'host';
  const seat = seats.find(
    (one) => one.id === seatId && one.via !== 'host' && (hosting || one.id === mine.id)
  );
  if (!seat) throw unavailable();
  const removed = await change(
    ctx,
    id,
    [
      walletStatement(
        ctx.db,
        `UPDATE split_seats SET state=? WHERE id=? AND state='seated'
         AND EXISTS (SELECT 1 FROM splits WHERE id=split_id AND state='gathering') RETURNING id`,
        hosting ? 'removed' : 'left',
        seatId
      ),
      drawAgain(ctx, row, seatId),
    ],
    seatId
  );
  if (removed) return;
  const after = await findTable(ctx, id);
  if (after.seats.some((one) => one.id === seatId && isSeated(one))) throw changed();
}

/** Gives every seat of a split that was just requested its share, and asks each guest who owes one. */
async function askEveryone(
  { db, wallet, now }: HostContext,
  splitId: string,
  bill: Pick<Bill, 'title' | 'currency'>,
  seats: readonly Pick<SeatRow, 'id' | 'via' | 'phone'>[],
  shares: Readonly<Record<string, number>>
): Promise<Statement[]> {
  // A request belongs to one seat for good, so asking again can only find the one already there.
  const asked = JSON.stringify(
    await Promise.all(
      seats.map(async ({ id, via, phone }) => {
        const cents = shares[id]!;
        const owes = via !== 'host' && cents > 0;
        return {
          id,
          phone,
          cents,
          requestId: owes
            ? 'cpl_' + (await hashSecretToken(id, 'pasillo:split-request:v1')).slice(0, 32)
            : null,
          codeHash: await hashSecretToken(generateRandomTokenHex(16), 'pasillo:payment-request:v1'),
        };
      })
    )
  );
  const nowIso = now.toISOString();
  const isRequested = `EXISTS (SELECT 1 FROM splits WHERE id=? AND state='requested')`;
  return [
    walletStatement(
      db,
      `INSERT INTO claimable_payment_links(id,workspace_id,sender_customer_id,kind,claim_code_hash,recipient_hint,asset_code,amount_cents,currency,note,status,expires_at,created_at,updated_at)
       SELECT json_extract(value,'$.requestId'),?,?,'payment_request',json_extract(value,'$.codeHash'),
         json_extract(value,'$.phone'),?,json_extract(value,'$.cents'),?,?,'open',?,?,?
       FROM json_each(?) WHERE json_extract(value,'$.requestId') IS NOT NULL AND ${isRequested}
       ON CONFLICT(id) DO NOTHING`,
      wallet.workspaceId,
      wallet.customerId,
      bill.currency === 'USD' ? 'USDC' : 'EURC',
      bill.currency,
      bill.title,
      new Date(now.getTime() + requestMs).toISOString(),
      nowIso,
      nowIso,
      asked,
      splitId
    ),
    walletStatement(
      db,
      `UPDATE split_seats SET (share_cents,request_id)=(
         SELECT json_extract(value,'$.cents'),json_extract(value,'$.requestId')
         FROM json_each(?) WHERE json_extract(value,'$.id')=split_seats.id
       ) WHERE split_id=? AND state='seated' AND share_cents IS NULL AND ${isRequested}`,
      asked,
      splitId,
      splitId
    ),
  ];
}

async function request(
  ctx: WalletContext,
  { splitId, mode, picks, shares }: Extract<SplitCommand, { op: 'request' }>
) {
  const { row, bill, seats } = await findHosted(ctx, splitId);
  if (row.state !== 'gathering') return;
  const seated = seats.filter(isSeated);
  if (seated.length < 2) throw new WalletFailure('NOBODY_SEATED');
  const everyone = seated.map(({ id }) => id);
  const agreed = sharesOf(bill, mode, picks, everyone);
  if (
    Object.keys(shares).length !== everyone.length ||
    everyone.some((id) => shares[id] !== agreed.shares[id])
  )
    throw changed();
  if (agreed.openCents) throw new WalletFailure('ITEMS_OPEN');
  const kept = Object.fromEntries(
    bill.items.flatMap(({ id }) => {
      const who = picks[id]?.filter((seat) => everyone.includes(seat)) ?? [];
      return who.length ? [[id, who]] : [];
    })
  );
  const done = await change(ctx, splitId, [
    walletStatement(
      ctx.db,
      `UPDATE splits SET state='requested',mode=?,picks_json=? WHERE id=? AND state='gathering'
       AND ${seatsTaken('splits.id')}=? AND NOT EXISTS (
         SELECT 1 FROM split_seats WHERE split_id=splits.id AND state='seated'
         AND id NOT IN (SELECT value FROM json_each(?))
       ) RETURNING id`,
      mode,
      JSON.stringify(kept),
      splitId,
      everyone.length,
      JSON.stringify(everyone)
    ),
    ...(await askEveryone(ctx, splitId, bill, seated, agreed.shares)),
  ]);
  if (done) await tellGuests(ctx, splitId);
  else if ((await findHosted(ctx, splitId)).row.state === 'gathering') throw changed();
}

/**
 * Pasillo may write only to someone who wrote to it within a day and has not told it to stop. The
 * host sees who heard, and is given a message to send to everyone else.
 */
async function tellGuests(ctx: TableContext, id: string) {
  const { db, now, send, origin } = ctx;
  if (!send) return;
  const table = await findTable(ctx, id);
  const at = now.getTime();
  const chat = `chat.channel='whatsapp' AND chat.external_user_id IN (seat.phone,'+'||seat.phone)`;
  const { results } = (await walletStatement(
    db,
    `SELECT seat.id,wallet.customer_id,wallet.locale FROM split_seats seat
     LEFT JOIN customer_wallets wallet ON wallet.stellar_deployed=1
       AND wallet.whatsapp_user_id IN (seat.phone,'+'||seat.phone)
     WHERE seat.split_id=? AND seat.request_id IS NOT NULL AND ((seat.via='link' AND seat.joined_at>?)
       OR EXISTS (SELECT 1 FROM channel_identities chat WHERE ${chat} AND chat.last_inbound_at>?))
     AND NOT EXISTS (SELECT 1 FROM channel_identities chat WHERE ${chat} AND chat.opted_out_at IS NOT NULL)
     AND (SELECT COUNT(*) FROM split_seats told WHERE told.phone=seat.phone AND told.told_at>?)<?
     GROUP BY seat.id`,
    id,
    at - chatOpenMs,
    new Date(at - chatOpenMs).toISOString(),
    at - dayMs,
    toldADay
  ).all()) as Results<{ id: string; customer_id: string | null; locale: string | null }>;
  await Promise.all(
    results.map(async ({ id: seatId, customer_id, locale }) => {
      const mine = table.seats.find((seat) => seat.id === seatId)!;
      if (!isUntold(mine, now)) return;
      const view = describe(ctx, { ...table, mine }) as GuestView;
      const language = locale ?? ctx.wallet.locale;
      const card = shareCard(view, mine.phone, language, customer_id !== null, origin);
      if (card && (await send(card).catch(() => false)))
        await walletStatement(db, 'UPDATE split_seats SET told_at=? WHERE id=?', at, seatId).run();
    })
  );
}

/**
 * Opens the table of a split its host approved in a chat, and asks everyone at once. An approval
 * that a server left halfway is finished again, so a second run only adds what is missing.
 */
export async function openPrepared(ctx: HostContext, split: PreparedSplit) {
  const { db, wallet, now } = ctx;
  const { id, bill, hostSeatId, guests } = split;
  const phone = addressedPhone(wallet.whatsappUserId);
  if (!phone) throw new WalletFailure('WALLET_NOT_LINKED', 403);
  const seats = [
    { id: hostSeatId, via: 'host' as const, phone, name: nameOf(wallet.displayName, phone) },
    ...guests.map(({ seatId, ...guest }) => ({ id: seatId, via: 'contact' as const, ...guest })),
  ];
  const at = now.getTime();
  const { number, choices } = drawNumbers();
  await db.batch([
    walletStatement(
      db,
      `INSERT INTO splits(id,host_customer_id,bill_json,beacon,invite_code,number,choices_json,state,mode,table_ends_at,created_at)
       VALUES(?,?,?,?,?,?,?,'requested','equal',?,?) ON CONFLICT(id) DO NOTHING`,
      id,
      wallet.customerId,
      JSON.stringify(bill),
      generateRandomTokenHex(12),
      inviteCode(),
      number,
      JSON.stringify(choices),
      at,
      at
    ),
    walletStatement(
      db,
      `INSERT INTO split_seats(id,split_id,position,phone,name,via,state,joined_at)
       SELECT json_extract(value,'$.id'),?,key,json_extract(value,'$.phone'),
         json_extract(value,'$.name'),json_extract(value,'$.via'),'seated',? FROM json_each(?)
       WHERE true ON CONFLICT(id) DO NOTHING`,
      id,
      at,
      JSON.stringify(seats)
    ),
    ...(await askEveryone(ctx, id, bill, seats, partsOf(split).shares)),
  ]);
  await wake(ctx, [id]);
  await tellGuests(ctx, id);
}

/** Answers the host in their chat, with a message to pass on to everyone Pasillo may not write to. */
export async function answerHost<Notice extends { receipt: { ok: boolean } }>(
  ctx: HostContext,
  id: string,
  answer: (words: string) => Promise<Notice | undefined>
) {
  const { locale, whatsappUserId } = ctx.wallet;
  const { seats } = describe(ctx, await findTable(ctx, id)) as HostView;
  // Someone may have paid before this answer leaves, and was asked all the same.
  const asked = seats.filter(({ via, shareCents }) => via !== 'host' && shareCents);
  const notice = await answer(askedWords(asked, locale));
  if (notice?.receipt.ok)
    await Promise.all(
      asked.flatMap((seat) => {
        const url = seat.messageUrl;
        const card = url && forwardCard(seat, url, addressedPhone(whatsappUserId)!, locale);
        return card ? [ctx.send?.(card).catch(() => false)] : [];
      })
    );
  return notice;
}

/** What a transfer to this person was for, when it paid someone's part of their bill. */
export async function paidFor(ctx: HostContext, network: string, txHash: string) {
  // The network can report a payment while its request is still being settled. The approval already
  // says which one it is.
  const paid = (await walletStatement(
    ctx.db,
    `SELECT seat.id,seat.split_id FROM wallet_approval_sessions approval JOIN split_seats seat
       ON seat.request_id=json_extract(approval.prepared_json,'$.actionMetadata.requestId')
     WHERE json_extract(approval.execution_result_json,'$.network')=?
       AND lower(json_extract(approval.execution_result_json,'$.txHash'))=?`,
    network,
    txHash.toLowerCase()
  ).first()) as Pick<SeatRow, 'id' | 'split_id'> | null;
  const [table] = paid ? await loadTables(ctx, [paid.split_id]) : [];
  if (table?.mine.via !== 'host') return null;
  const split = describe(ctx, table) as HostView;
  const seats = split.seats.map((seat) =>
    seat.seatId === paid!.id ? { ...seat, state: 'paid' as const } : seat
  );
  const guest = seats.find((seat) => seat.seatId === paid!.id)!;
  return paidWords({ ...split, seats }, guest, ctx.wallet.locale);
}

async function cash(ctx: WalletContext, id: string, seatId: string) {
  const isGuest = (seat: SeatRow) => seat.id === seatId && seat.via !== 'host' && isSeated(seat);
  if (!(await findHosted(ctx, id)).seats.some(isGuest)) throw unavailable();
  const marked = await change(ctx, id, [
    walletStatement(
      ctx.db,
      `UPDATE split_seats SET paid_in_cash=1 WHERE id=? AND request_id IS NOT NULL AND paid_in_cash=0
       AND EXISTS (SELECT 1 FROM splits WHERE id=split_id AND state='requested')
       AND NOT EXISTS (
         SELECT 1 FROM claimable_payment_links WHERE id=request_id AND status IN ('paying','claimed')
       ) RETURNING id`,
      seatId
    ),
    walletStatement(
      ctx.db,
      `UPDATE claimable_payment_links SET status='cancelled',updated_at=? WHERE status='open'
       AND id=(SELECT request_id FROM split_seats WHERE id=? AND paid_in_cash=1)`,
      ctx.now.toISOString(),
      seatId
    ),
  ]);
  if (marked) return;
  const seat = (await findHosted(ctx, id)).seats.find(isGuest)!;
  if (seat.paid_in_cash) return;
  throw ['paying', 'claimed'].includes(seat.link_status ?? '')
    ? new WalletFailure('SPLIT_IN_PAYMENT')
    : changed();
}

async function close(ctx: WalletContext, id: string) {
  await findHosted(ctx, id);
  const closed = await change(ctx, id, [
    // A payment that fails gives its request back, so closing around one could leave it payable.
    walletStatement(
      ctx.db,
      `UPDATE splits SET state='closed' WHERE id=? AND state<>'closed' AND NOT EXISTS (
         SELECT 1 FROM split_seats seat JOIN claimable_payment_links link ON link.id=seat.request_id
         WHERE seat.split_id=splits.id AND link.status='paying'
       ) RETURNING id`,
      id
    ),
    walletStatement(
      ctx.db,
      `UPDATE claimable_payment_links SET status='cancelled',updated_at=? WHERE status='open'
       AND id IN (SELECT request_id FROM split_seats WHERE split_id=?)
       AND EXISTS (SELECT 1 FROM splits WHERE id=? AND state='closed')`,
      ctx.now.toISOString(),
      id,
      id
    ),
  ]);
  if (!closed && (await findHosted(ctx, id)).row.state !== 'closed')
    throw new WalletFailure('SPLIT_IN_PAYMENT');
}

async function apply(ctx: WalletContext, command: SplitCommand): Promise<string> {
  switch (command.op) {
    case 'open':
      return open(ctx, command.bill);
    case 'join':
      return join(ctx, command.beacon);
    case 'confirm':
      await confirm(ctx, command.splitId, command.number);
      break;
    case 'add':
      await add(ctx, command.splitId, command.name, command.phone);
      break;
    case 'remove':
      await remove(ctx, command.splitId, command.seatId);
      break;
    case 'request':
      await request(ctx, command);
      break;
    case 'cash':
      await cash(ctx, command.splitId, command.seatId);
      break;
    case 'close':
      await close(ctx, command.splitId);
  }
  return command.splitId;
}

export async function changeSplit(ctx: WalletContext, command: SplitCommand) {
  return readSplit(ctx, await apply(ctx, command));
}

export async function readSplit(ctx: WalletContext, id: string) {
  const table = await findTable(ctx, id);
  await chooseLetGo(ctx, [table]);
  const split = describe(ctx, table);
  return splitReply.parse({ ok: true, now: ctx.now.toISOString(), split });
}

/** The ones a person can still act on come first, and the newest of those before the rest. */
async function myTables(ctx: TableContext, limit: number) {
  const { results } = (await walletStatement(
    ctx.db,
    `SELECT split.id FROM split_seats mine JOIN splits split ON split.id=mine.split_id
     WHERE mine.phone=? AND mine.state='seated'
     ORDER BY CASE split.state WHEN 'gathering' THEN 1 WHEN 'closed' THEN 0 ELSE EXISTS (
       SELECT 1 FROM split_seats seat JOIN claimable_payment_links link ON link.id=seat.request_id
       WHERE seat.split_id=split.id AND seat.paid_in_cash=0 AND link.status<>'claimed'
       AND (mine.via='host' OR (seat.id=mine.id AND link.status='open' AND link.expires_at>?))
     ) END DESC, split.created_at DESC, split.id LIMIT ?`,
    addressedPhone(ctx.wallet.whatsappUserId),
    ctx.now.toISOString(),
    limit
  ).all()) as Results<{ id: string }>;
  return loadTables(
    ctx,
    results.map(({ id }) => id)
  );
}

export async function listSplits(ctx: WalletContext) {
  const tables = await myTables(ctx, listLimit);
  await chooseLetGo(ctx, tables);
  return splitsReply.parse({
    ok: true,
    now: ctx.now.toISOString(),
    splits: tables.map((table) => describe(ctx, table)),
  });
}

/** The table that is waiting for someone who has no wallet, so cannot have opened one. */
export async function awaitedAt(ctx: TableContext): Promise<Seated | null> {
  const [table] = await myTables(ctx, 1);
  return table
    ? { view: describe(ctx, table) as GuestView, hostLocale: table.row.host_locale }
    : null;
}
