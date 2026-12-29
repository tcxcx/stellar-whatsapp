import type { Transaction } from '@stellar/stellar-sdk';

/** The part of a D1 database that turns need. */
export interface FeePayerDatabase {
  prepare(query: string): { bind(...values: unknown[]): unknown };
}

/**
 * Stellar includes one transaction per account in each ledger, and nodes accept two that carry the
 * same number although only one can be paid. An envelope holds the account's next number until a
 * ledger includes it or it expires, so everyone who sends from the account takes turns.
 */
export function feePayerTurns(db: FeePayerDatabase) {
  const row = (query: string, tx: Transaction, ...more: number[]) => {
    const values = [tx.source, tx.sequence, Number(tx.timeBounds?.maxTime), ...more];
    return (db.prepare(query).bind(...values) as { first(): Promise<unknown> }).first();
  };
  return {
    async take(tx: Transaction) {
      const now = Math.floor(Date.now() / 1000);
      return Boolean(
        await row(
          `INSERT INTO stellar_fee_payer_turns (account, sequence, expires_at) VALUES (?, ?, ?)
           ON CONFLICT (account) DO UPDATE
             SET sequence = excluded.sequence, expires_at = excluded.expires_at
             WHERE sequence < excluded.sequence OR expires_at < ?
           RETURNING account`,
          tx,
          now
        )
      );
    },
    /** For an envelope that was never sent. A failure only makes the next one wait for the expiry. */
    async giveBack(tx: Transaction) {
      await row(
        `DELETE FROM stellar_fee_payer_turns WHERE account = ? AND sequence = ? AND expires_at = ?
         RETURNING account`,
        tx
      ).catch(() => {});
    },
  };
}
