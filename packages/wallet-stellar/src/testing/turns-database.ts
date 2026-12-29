import { Database } from 'bun:sqlite';

/** A database with the real migration, used the way D1 is. */
export async function turnsDatabase() {
  const sqlite = new Database(':memory:');
  const migration = new URL('../../../db/migrations/0045_fee_payer_turns.sql', import.meta.url);
  sqlite.exec(await Bun.file(migration).text());
  return {
    prepare: (sql: string) => ({
      bind: (...values: string[]) => ({ first: async () => sqlite.query(sql).get(...values) }),
    }),
  };
}
