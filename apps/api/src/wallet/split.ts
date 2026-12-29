import { hashSecretToken } from '@stellar-whatsapp/db';
import {
  MAX_SEATS,
  sharesOf,
  splitReply,
  splitsReply,
  TABLE_SECONDS,
  type Bill,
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
import { drawNumbers, letGoLeadMs, randomBelow } from './nearby';
import { WalletFailure } from './operations';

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
/** No characters that are read or typed as another one. */
const inviteAlphabet = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

/** One answer for unknown, expired and foreign tables, so a caller cannot probe them. */
const unavailable = () => new WalletFailure('SPLIT_UNAVAILABLE', 404);
/** What the caller was looking at has moved on. Reading it again shows how. */
const changed = () => new WalletFailure('SPLIT_CHANGED');

const isSeated = ({ state }: SeatRow) => state === 'seated';
const isGathering = ({ state, table_ends_at }: SplitRow, now: number) =>
  state === 'gathering' && table_ends_at > now;
const nameOf = (name: string | null | undefined, phone: string) =>
  name?.trim().slice(0, 80).trim() || '•• ' + phone.slice(-2);
const inviteCode = () =>
  Array.from({ length: 8 }, () => inviteAlphabet[randomBelow(inviteAlphabet.length)]).join('');

async function loadTables(ctx: WalletContext, ids: readonly string[]): Promise<Table[]> {
  const { db, wallet } = ctx;
  const wanted = JSON.stringify(ids);
  const [splits, seats] = (await db.batch([
    walletStatement(
      db,
      'SELECT * FROM splits WHERE id IN (SELECT value FROM json_each(?))',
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
  await chooseLetGo(ctx, seats.results);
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
async function chooseLetGo({ db, now }: WalletContext, seats: SeatRow[]) {
  const landed = seats.filter((seat) => seat.link_status === 'claimed' && seat.let_go_at === null);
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

async function findTable(ctx: WalletContext, id: string) {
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

function describe({ now }: WalletContext, { row, bill, seats, mine }: Table): SplitView {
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
  if (mine.via === 'host')
    return {
      ...base,
      role: 'host',
      state,
      bill,
      mode: row.mode,
      picks,
      seats: seated.map((seat) => ({ ...seatView(seat), messageUrl: null })),
      table:
        gathering && seated.length < MAX_SEATS
          ? {
              beacon: row.beacon,
              number: row.number,
              inviteUrl: null,
              expiresAt: new Date(row.table_ends_at).toISOString(),
            }
          : null,
    };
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

/**
 * Every change is one guarded statement, with the writes that follow from it in the same
 * transaction. False means the guard did not hold, because the table moved on first.
 */
async function change(
  ctx: WalletContext,
  splitId: string,
  statements: [Statement, ...Statement[]],
  removedSeatId?: string
) {
  const [first] = (await ctx.db.batch(statements)) as Results<unknown>[];
  if (!first!.results.length) return false;
  for (const customerId of await customersAtTable(ctx.db, 'split_id', [splitId], removedSeatId))
    ctx.changed(customerId);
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

/** Someone whose number was seen or guessed against must not be able to use it a second time. */
function drawAgain({ db }: WalletContext, row: SplitRow, seatId: string) {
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

async function join(ctx: WalletContext, beacon: string) {
  const { db, wallet, store } = ctx;
  const now = ctx.now.getTime();
  const phone = addressedPhone(wallet.whatsappUserId);
  const found = (await walletStatement(
    db,
    'SELECT id,host_customer_id FROM splits WHERE beacon=?',
    beacon
  ).first()) as Pick<SplitRow, 'id' | 'host_customer_id'> | null;
  if (!found || !phone || found.host_customer_id === wallet.customerId) throw unavailable();
  const host = await store.getCustomerWallet(found.host_customer_id);
  if (!host?.stellarDeployed || host.stellarNetwork !== wallet.stellarNetwork) throw unavailable();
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
    phone,
    nameOf(wallet.displayName, phone),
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
  ]);
  if (answered || answer !== 'seated') return;
  const after = await findTable(ctx, id);
  if (after.mine.state === 'matching' && after.seats.filter(isSeated).length >= MAX_SEATS)
    throw new WalletFailure('TABLE_FULL');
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

async function request(
  ctx: WalletContext,
  { splitId, mode, picks, shares }: Extract<SplitCommand, { op: 'request' }>
) {
  const { db, wallet, now } = ctx;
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
  // A request belongs to one seat for good, so asking again can only find the one already there.
  const asked = JSON.stringify(
    await Promise.all(
      seated.map(async ({ id, via, phone }) => {
        const cents = agreed.shares[id]!;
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
  const kept = Object.fromEntries(
    bill.items.flatMap(({ id }) => {
      const who = picks[id]?.filter((seat) => everyone.includes(seat)) ?? [];
      return who.length ? [[id, who]] : [];
    })
  );
  const nowIso = now.toISOString();
  const isRequested = `EXISTS (SELECT 1 FROM splits WHERE id=? AND state='requested')`;
  const done = await change(ctx, splitId, [
    walletStatement(
      db,
      `UPDATE splits SET state='requested',mode=?,picks_json=? WHERE id=? AND state='gathering'
       AND ${seatsTaken('splits.id')}=? AND NOT EXISTS (
         SELECT 1 FROM split_seats WHERE split_id=splits.id AND state='seated'
         AND id NOT IN (SELECT json_extract(value,'$.id') FROM json_each(?))
       ) RETURNING id`,
      mode,
      JSON.stringify(kept),
      splitId,
      everyone.length,
      asked
    ),
    walletStatement(
      db,
      `INSERT INTO claimable_payment_links(id,workspace_id,sender_customer_id,kind,claim_code_hash,recipient_hint,asset_code,amount_cents,currency,status,expires_at,created_at,updated_at)
       SELECT json_extract(value,'$.requestId'),?,?,'payment_request',json_extract(value,'$.codeHash'),
         json_extract(value,'$.phone'),?,json_extract(value,'$.cents'),?,'open',?,?,?
       FROM json_each(?) WHERE json_extract(value,'$.requestId') IS NOT NULL AND ${isRequested}
       ON CONFLICT(id) DO NOTHING`,
      wallet.workspaceId,
      wallet.customerId,
      bill.currency === 'USD' ? 'USDC' : 'EURC',
      bill.currency,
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
  ]);
  if (!done && (await findHosted(ctx, splitId)).row.state === 'gathering') throw changed();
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
  const split = describe(ctx, await findTable(ctx, id));
  return splitReply.parse({ ok: true, now: ctx.now.toISOString(), split });
}

export async function listSplits(ctx: WalletContext) {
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
    listLimit
  ).all()) as Results<{ id: string }>;
  const tables = await loadTables(
    ctx,
    results.map(({ id }) => id)
  );
  return splitsReply.parse({
    ok: true,
    now: ctx.now.toISOString(),
    splits: tables.map((table) => describe(ctx, table)),
  });
}
