import type { Transaction } from '@stellar/stellar-sdk';
import { pause, type Wait } from './stellar-rpc';
import type { StellarSubmissionReceipt } from './submission';

/** The part of a D1 database that turns need. */
export interface FeePayerDatabase {
  prepare(query: string): { bind(...values: unknown[]): unknown };
}

const TRY_EVERY_MS = 2_000;

/**
 * Stellar includes one transaction per account in each ledger, and nodes accept two that carry the
 * same number although only one can be paid. An envelope holds the account's next number until a
 * ledger includes it or it expires, so everyone who sends from the account takes turns of about 5
 * seconds. Rejects only when nothing was sent, and so must `send`.
 */
export async function sendInTurn(
  turns: { readonly db?: FeePayerDatabase; readonly wait?: Wait; readonly tries: number },
  /** Reads the account's number again each time. */
  build: () => Promise<Transaction>,
  send: (tx: Transaction) => Promise<StellarSubmissionReceipt>
): Promise<StellarSubmissionReceipt> {
  const { db, wait = pause } = turns;
  const row = async (query: string, tx: Transaction, ...more: number[]) => {
    const values = [tx.source, tx.sequence, Number(tx.timeBounds?.maxTime), ...more];
    const statement = db?.prepare(query).bind(...values) as { first(): Promise<unknown> };
    return Boolean(await statement.first());
  };
  const take = (tx: Transaction) =>
    row(
      `INSERT INTO stellar_fee_payer_turns (account, sequence, expires_at) VALUES (?, ?, ?)
       ON CONFLICT (account) DO UPDATE
         SET sequence = excluded.sequence, expires_at = excluded.expires_at
         WHERE sequence < excluded.sequence OR expires_at < ?
       RETURNING account`,
      tx,
      Math.floor(Date.now() / 1000)
    );

  let tx = await build();
  for (let tries = 1; db && !(await take(tx)); tries++) {
    if (tries === turns.tries) throw new Error('STELLAR_FEE_PAYER_BUSY');
    await wait(TRY_EVERY_MS);
    tx = await build();
  }

  // Nobody else needs to wait for an envelope that was never sent. If this fails, it expires.
  const giveBack = async () => {
    if (!db) return;
    await row(
      `DELETE FROM stellar_fee_payer_turns WHERE account = ? AND sequence = ? AND expires_at = ?
       RETURNING account`,
      tx
    ).catch(() => {});
  };
  const receipt = await send(tx).catch(async (error: unknown) => {
    await giveBack();
    throw error;
  });
  if (receipt.status === 'failed') await giveBack();
  return receipt;
}
