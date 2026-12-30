import type { CustomerWalletRecord, D1DatabaseLike } from '@stellar-whatsapp/db';
import {
  formatMoneyWithCode,
  getMessages,
  isolateLtr,
  resolveLanguageCode,
  t,
} from '@stellar-whatsapp/i18n';
import {
  sendTestDollars,
  STELLAR_ENVELOPE_SECONDS,
  type StellarOutcome,
  type TestBankEnv,
  testBankAddress,
} from '@stellar-whatsapp/wallet-stellar';
import {
  type PaymentCheckBindings,
  readOutcome,
  STALLED_AFTER_MS,
  watchPayment,
} from '../approval/payment-checks';
import { walletStatement } from '../wallet-session';
import type { TestMoney } from './contract';

const network = 'stellar-testnet';
/** Enough to try everything once. It is worth nothing outside the test network. */
const amountCents = 2_500;
const AGAIN_AFTER_MS = 24 * 60 * 60_000;

interface Asker {
  readonly db: D1DatabaseLike;
  readonly env: TestBankEnv & PaymentCheckBindings;
  readonly wallet: CustomerWalletRecord;
  readonly now: Date;
}

/** A customer's last gift. It has a hash once it was sent, and stays to keep them one a day. */
interface Gift {
  readonly asked_at: number;
  readonly tx_hash: string | null;
  readonly sent_at: number | null;
  readonly arrived_at: number | null;
}

const canReceive = ({ env, wallet }: Pick<Asker, 'env' | 'wallet'>) =>
  wallet.stellarDeployed &&
  wallet.stellarNetwork === network &&
  Boolean(env.PAYMENT_CHECKS) &&
  testBankAddress(env) !== null;

const lastGift = (db: D1DatabaseLike, customerId: string) =>
  walletStatement(
    db,
    'SELECT asked_at,tx_hash,sent_at,arrived_at FROM test_money WHERE customer_id=?',
    customerId
  ).first() as Promise<Gift | null>;

const forget = (db: D1DatabaseLike, customerId: string, askedAt: number) =>
  walletStatement(
    db,
    'DELETE FROM test_money WHERE customer_id=? AND asked_at=?',
    customerId,
    askedAt
  ).run();

export async function testMoney(asker: Asker): Promise<TestMoney | null> {
  if (!canReceive(asker)) return null;
  const gift = await lastGift(asker.db, asker.wallet.customerId);
  if (!gift || gift.asked_at <= asker.now.getTime() - AGAIN_AFTER_MS)
    return { amountCents, state: 'offered' };
  return gift.arrived_at === null ? { amountCents, state: 'coming' } : null;
}

/** False when there is none to give now. The timer sends it, so nobody waits for the network. */
export async function askForTestMoney(asker: Asker): Promise<boolean> {
  if (!canReceive(asker)) return false;
  const { db, env, wallet } = asker;
  const now = asker.now.getTime();
  const asked = await walletStatement(
    db,
    `INSERT INTO test_money (customer_id,asked_at) VALUES (?,?)
     ON CONFLICT (customer_id) DO UPDATE
       SET asked_at=excluded.asked_at,tx_hash=NULL,sent_at=NULL,arrived_at=NULL
       WHERE asked_at<=?
     RETURNING customer_id`,
    wallet.customerId,
    now,
    now - AGAIN_AFTER_MS
  ).first();
  if (!asked) return false;
  try {
    await watchPayment(env, { kind: 'test_money', id: wallet.customerId });
  } catch (error) {
    await forget(db, wallet.customerId, now);
    throw error;
  }
  return true;
}

/** What someone reads on WhatsApp once the money is there. */
export function testMoneyWords(cents: number, currency: string, locale: string | null | undefined) {
  const lang = resolveLanguageCode(locale, 'es');
  const amount = isolateLtr(formatMoneyWithCode(cents, currency, lang), lang);
  return t(getMessages(lang, 'es').whatsapp.deposit.testMoney, { amount });
}

interface Giver extends Omit<Asker, 'wallet' | 'now'> {
  readonly wallet: CustomerWalletRecord | null;
  readonly now: () => Date;
  readonly fetchImpl?: typeof fetch;
  /** Files what the transaction moved, and tells whoever it paid. */
  readonly file: (
    transaction: Extract<StellarOutcome, { kind: 'included' }>['transaction']
  ) => Promise<unknown>;
  readonly changed: () => void;
}

async function send(giver: Giver, customerId: string, askedAt: number) {
  const { db, env, wallet, now, fetchImpl } = giver;
  if (!wallet || !canReceive({ env, wallet })) throw new Error('TEST_MONEY_UNAVAILABLE');
  const gift = {
    amountCents,
    recipientAddress: wallet.stellarAddress,
    async beforeBroadcast(txHash: string) {
      const kept = await walletStatement(
        db,
        `UPDATE test_money SET tx_hash=?,sent_at=?
         WHERE customer_id=? AND asked_at=? AND tx_hash IS NULL RETURNING customer_id`,
        txHash,
        now().getTime(),
        customerId,
        askedAt
      ).first();
      if (!kept) throw new Error('TEST_MONEY_ALREADY_SENT');
    },
  };
  await sendTestDollars(env, gift, { fetchImpl });
}

/** Sends a gift once and follows it to its end. Returns like every other payment check. */
export async function checkTestMoney(giver: Giver, customerId: string): Promise<number | null> {
  const { db, env, now, fetchImpl, file, changed } = giver;
  const asked = await lastGift(db, customerId);
  if (!asked || asked.arrived_at !== null) return null;
  const giveUp = async () => {
    await forget(db, customerId, asked.asked_at);
    changed();
    return null;
  };
  if (!asked.tx_hash)
    await send(giver, customerId, asked.asked_at).catch(async (error) => {
      if (now().getTime() - asked.asked_at > STALLED_AFTER_MS) await giveUp();
      throw error;
    });
  const { tx_hash: txHash, sent_at: sentAt } = (await lastGift(db, customerId)) ?? asked;
  if (!txHash || !sentAt) return null;
  const broadcast = {
    startedAt: new Date(sentAt).toISOString(),
    maxTime: Math.floor(sentAt / 1000) + STELLAR_ENVELOPE_SECONDS,
  };
  const outcome = await readOutcome({ network, txHash, broadcast }, env, fetchImpl);
  if (outcome.kind === 'unknown') return sentAt;
  if (outcome.kind === 'impossible' || outcome.status === 'failed') return giveUp();
  await file(outcome.transaction);
  await walletStatement(
    db,
    'UPDATE test_money SET arrived_at=? WHERE customer_id=? AND tx_hash=?',
    now().getTime(),
    customerId,
    txHash
  ).run();
  changed();
  return null;
}
