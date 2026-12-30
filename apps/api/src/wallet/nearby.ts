import {
  JOINED_SECONDS,
  MEETING_SECONDS,
  meetingReply,
  type MeetingCommand,
  type MeetingView,
  type NearbyPerson,
} from '@stellar-whatsapp/nearby';
import { walletApprovalState } from '@stellar-whatsapp/intelligence';
import { addressedPhone } from '../approval/claims';
import { generateRandomTokenHex, walletStatement } from '../wallet-session';
import type { WalletContext } from './context';
import { WalletFailure, type ActionSuccess } from './operations';

type Currency = 'USD' | 'EUR';
type MeetingRow = {
  id: string;
  receiver_customer_id: string;
  number: number;
  choices_json: string;
  expires_at: number;
} & (
  | { state: 'open'; beacon: string; sender_customer_id: null }
  | { state: 'choosing' | 'ready'; sender_customer_id: string }
  | {
      state: 'paying';
      sender_customer_id: string;
      amount_cents: number;
      currency: Currency;
      intent_id: string | null;
      let_go_at: number | null;
    }
  | {
      state: 'closed';
      sender_customer_id: string | null;
      closed_reason: Extract<MeetingView, { state: 'closed' }>['reason'];
    }
);
type Payment = Extract<MeetingView, { state: 'paying' }>['payment'];

const paymentState: Record<ReturnType<typeof walletApprovalState>, Payment> = {
  pending: 'reviewing',
  submitted: 'submitted',
  unconfirmed: 'submitted',
  confirmed: 'confirmed',
  rejected: 'stopped',
  expired: 'stopped',
  failed: 'stopped',
  reversed: 'stopped',
  reauthorization_required: 'stopped',
};

const retentionMs = 24 * 60 * 60 * 1000;
/** Long enough for both phones to hear of a confirmed payment before they show it cross. */
export const letGoLeadMs = 900;

/** One answer for unknown, expired, taken and foreign meetings, so a caller cannot probe them. */
const unavailable = () => new WalletFailure('MEETING_UNAVAILABLE', 404);

export function randomBelow(limit: number) {
  const ceiling = 2 ** 32 - (2 ** 32 % limit);
  let value: number;
  do value = crypto.getRandomValues(new Uint32Array(1))[0]!;
  while (value >= ceiling);
  return value % limit;
}

export function drawNumbers(except: readonly number[] = []) {
  const drawn = new Set<number>();
  while (drawn.size < 3) {
    const next = 100 + randomBelow(900);
    if (!except.includes(next)) drawn.add(next);
  }
  const choices = [...drawn];
  return { choices, number: choices[randomBelow(choices.length)]! };
}

function announce(ctx: WalletContext, row: MeetingRow) {
  ctx.changed(row.receiver_customer_id);
  if (row.sender_customer_id) ctx.changed(row.sender_customer_id);
}

/** Every state change is a single guarded UPDATE. Null means another request got there first. */
async function transition(
  ctx: WalletContext,
  update: string,
  ...params: (string | number | null)[]
) {
  const row = (await walletStatement(
    ctx.db,
    `UPDATE nearby_meetings SET ${update} RETURNING *`,
    ...params
  ).first()) as MeetingRow | null;
  if (row) announce(ctx, row);
  return row;
}

async function find(ctx: WalletContext, key: 'id' | 'beacon', value: string) {
  return (await walletStatement(
    ctx.db,
    `SELECT * FROM nearby_meetings WHERE ${key}=?`,
    value
  ).first()) as MeetingRow | null;
}

async function findOwn(ctx: WalletContext, id: string) {
  const row = await find(ctx, 'id', id);
  const me = ctx.wallet.customerId;
  if (!row || (row.receiver_customer_id !== me && row.sender_customer_id !== me))
    throw unavailable();
  return row;
}

async function describePerson(ctx: WalletContext, customerId: string): Promise<NearbyPerson> {
  const wallet = await ctx.store.getCustomerWallet(customerId);
  const phone = addressedPhone(wallet?.whatsappUserId);
  if (!wallet || !phone) throw unavailable();
  return { name: wallet.displayName || null, phoneEnding: phone.slice(-2) };
}

/** The first phone to see the confirmation picks the moment, and the other is given the same one. */
async function letGoAt(ctx: WalletContext, row: Extract<MeetingRow, { state: 'paying' }>) {
  const saved =
    row.let_go_at ??
    (
      (await walletStatement(
        ctx.db,
        'UPDATE nearby_meetings SET let_go_at=COALESCE(let_go_at,?) WHERE id=? RETURNING let_go_at',
        ctx.now.getTime() + letGoLeadMs,
        row.id
      ).first()) as { let_go_at: number } | null
    )?.let_go_at;
  return saved == null ? null : new Date(saved).toISOString();
}

async function meetingView(ctx: WalletContext, row: MeetingRow): Promise<MeetingView> {
  const receiving = row.receiver_customer_id === ctx.wallet.customerId;
  const role = receiving ? 'receiver' : 'sender';
  const base = { meetingId: row.id, expiresAt: new Date(row.expires_at).toISOString() };
  if (row.state === 'closed') return { ...base, role, state: 'closed', reason: row.closed_reason };
  const intentId = row.state === 'paying' ? row.intent_id : null;
  if (!intentId && row.expires_at <= ctx.now.getTime())
    return { ...base, role, state: 'closed', reason: 'expired' };
  if (row.state === 'open') return { ...base, role: 'receiver', state: 'open', beacon: row.beacon };
  if (row.state === 'choosing' && receiving)
    return { ...base, role: 'receiver', state: 'matching', number: row.number };
  const person = await describePerson(
    ctx,
    receiving ? row.sender_customer_id : row.receiver_customer_id
  );
  switch (row.state) {
    case 'choosing':
      return {
        ...base,
        role: 'sender',
        state: 'choosing',
        person,
        choices: JSON.parse(row.choices_json),
      };
    case 'ready':
      return { ...base, role, state: 'ready', person };
    case 'paying': {
      const session = intentId ? await ctx.store.getWalletApprovalSession(intentId) : null;
      const payment = session ? paymentState[walletApprovalState(session, ctx.now)] : 'reviewing';
      return {
        ...base,
        expiresAt: session?.expiresAt ?? base.expiresAt,
        role,
        state: 'paying',
        person,
        payment,
        amountCents: row.amount_cents,
        currency: row.currency,
        letGoAt: payment === 'confirmed' ? await letGoAt(ctx, row) : null,
      };
    }
  }
}

const reply = async (ctx: WalletContext, row: MeetingRow) =>
  meetingReply.parse({
    ok: true,
    now: ctx.now.toISOString(),
    meeting: await meetingView(ctx, row),
  });

async function open(ctx: WalletContext) {
  const { db, wallet } = ctx;
  if (!addressedPhone(wallet.whatsappUserId)) throw new WalletFailure('WALLET_NOT_LINKED', 403);
  const now = ctx.now.getTime();
  const { number, choices } = drawNumbers();
  const [, closed, opened] = (await db.batch([
    walletStatement(db, 'DELETE FROM nearby_meetings WHERE expires_at<?', now - retentionMs),
    walletStatement(
      db,
      `UPDATE nearby_meetings SET state='closed',closed_reason='left'
       WHERE receiver_customer_id=? AND state IN ('open','choosing','ready') AND expires_at>? RETURNING *`,
      wallet.customerId,
      now
    ),
    // The beacon is stored readable because the receiver broadcasts it to everyone in range.
    walletStatement(
      db,
      `INSERT INTO nearby_meetings(id,beacon,receiver_customer_id,number,choices_json,state,expires_at)
       VALUES(?,?,?,?,?,'open',?) RETURNING *`,
      'nm_' + crypto.randomUUID(),
      generateRandomTokenHex(12),
      wallet.customerId,
      number,
      JSON.stringify(choices),
      now + MEETING_SECONDS * 1000
    ),
  ])) as { results: MeetingRow[] }[];
  for (const row of closed!.results) announce(ctx, row);
  return opened!.results[0]!;
}

async function join(ctx: WalletContext, beacon: string) {
  const { wallet, store } = ctx;
  const me = wallet.customerId;
  const now = ctx.now.getTime();
  const found = await find(ctx, 'beacon', beacon);
  if (!found || found.receiver_customer_id === me || !addressedPhone(wallet.whatsappUserId))
    throw unavailable();
  if (found.sender_customer_id === me) return found;
  const receiver = await store.getCustomerWallet(found.receiver_customer_id);
  if (!receiver?.stellarDeployed || receiver.stellarNetwork !== wallet.stellarNetwork)
    throw unavailable();
  const joined = await transition(
    ctx,
    // Names are self-chosen, so everyone matches the number, including people already saved.
    `state='choosing',sender_customer_id=?,expires_at=? WHERE id=? AND state='open' AND expires_at>?`,
    me,
    now + JOINED_SECONDS * 1000,
    found.id,
    now
  );
  return joined ?? (await findOwn(ctx, found.id));
}

async function confirm(ctx: WalletContext, id: string, number: number | null) {
  const me = ctx.wallet.customerId;
  const confirmed = await transition(
    ctx,
    `state=CASE WHEN number=? THEN 'ready' ELSE 'closed' END,
     closed_reason=CASE WHEN number=? THEN NULL ELSE 'number_mismatch' END
     WHERE id=? AND sender_customer_id=? AND state='choosing' AND expires_at>?`,
    number,
    number,
    id,
    me,
    ctx.now.getTime()
  );
  if (confirmed) return confirmed;
  const row = await findOwn(ctx, id);
  if (row.sender_customer_id !== me) throw unavailable();
  return row;
}

async function leave(ctx: WalletContext, id: string) {
  const me = ctx.wallet.customerId;
  const left = await transition(
    ctx,
    `state='closed',closed_reason='left' WHERE id=? AND (receiver_customer_id=? OR sender_customer_id=?)
     AND state IN ('open','choosing','ready') AND expires_at>?`,
    id,
    me,
    me,
    ctx.now.getTime()
  );
  if (left) return left;
  return findOwn(ctx, id);
}

export async function changeMeeting(ctx: WalletContext, command: MeetingCommand) {
  switch (command.op) {
    case 'open':
      return reply(ctx, await open(ctx));
    case 'join':
      return reply(ctx, await join(ctx, command.beacon));
    case 'confirm':
      return reply(ctx, await confirm(ctx, command.meetingId, command.number));
    case 'leave': {
      const left = await reply(ctx, await leave(ctx, command.meetingId));
      if (left.meeting.state === 'paying') throw new WalletFailure('MEETING_IN_PAYMENT', 409);
      return left;
    }
  }
}

export async function readMeeting(ctx: WalletContext, id: string) {
  return reply(ctx, await findOwn(ctx, id));
}

export async function payMeeting(
  ctx: WalletContext,
  id: string,
  payment: { amountCents: number; currency: Currency },
  stage: (receiverCustomerId: string) => Promise<ActionSuccess>
) {
  const claimed = await transition(
    ctx,
    `state='paying',amount_cents=?,currency=?
     WHERE id=? AND sender_customer_id=? AND state='ready' AND expires_at>?`,
    payment.amountCents,
    payment.currency,
    id,
    ctx.wallet.customerId,
    ctx.now.getTime()
  );
  if (!claimed) throw unavailable();
  const unstaged = `WHERE id=? AND state='paying' AND intent_id IS NULL`;
  let staged: ActionSuccess;
  try {
    staged = await stage(claimed.receiver_customer_id);
  } catch (error) {
    // A WalletFailure proves no approval is left standing. After any other error one might be,
    // so the meeting stays claimed and expires instead of allowing a second approval.
    if (error instanceof WalletFailure)
      await transition(ctx, `state='ready',amount_cents=NULL,currency=NULL ${unstaged}`, id);
    throw error;
  }
  await transition(ctx, `intent_id=? ${unstaged}`, staged.intentId ?? null, id);
  return staged;
}
