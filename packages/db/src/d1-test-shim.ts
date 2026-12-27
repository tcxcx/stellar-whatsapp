import { Database, type SQLQueryBindings } from 'bun:sqlite';
import type { D1DatabaseLike } from './d1-store';

interface BatchStatementResult {
  results: unknown[];
  success: true;
  meta: Record<string, never>;
}

function toSqliteBindings(values: unknown[]): SQLQueryBindings[] {
  return values.map((value) => {
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'bigint' ||
      typeof value === 'boolean' ||
      value instanceof Uint8Array
    ) {
      return value;
    }
    return String(value);
  });
}

export function createSqliteBackedD1Shim(dbPath = ':memory:'): {
  d1: D1DatabaseLike;
  sqlite: Database;
  close(): void;
} {
  const sqlite = new Database(dbPath);
  const syncRunners = new WeakMap<object, () => BatchStatementResult>();

  const makeStatement = (query: string, params: unknown[] = []) => {
    const runAllSync = (): BatchStatementResult => {
      const results = sqlite.query(query).all(...toSqliteBindings(params));
      return { results, success: true, meta: {} };
    };

    const statement = {
      bind(...values: unknown[]) {
        return makeStatement(query, values);
      },
      async all() {
        return runAllSync();
      },
      async first() {
        const row = sqlite.query(query).get(...toSqliteBindings(params));
        return row ?? null;
      },
      async run() {
        const info = sqlite.query(query).run(...toSqliteBindings(params));
        return { results: [], success: true, meta: info };
      },
      async raw() {
        return sqlite.query(query).values(...toSqliteBindings(params));
      },
    };

    syncRunners.set(statement, runAllSync);
    return statement;
  };

  // Run statements synchronously inside a SQLite transaction so a failure rolls back the batch like D1.
  const runBatchTransaction = sqlite.transaction((statements: unknown[]) =>
    statements.map((stmt) => {
      if (typeof stmt !== 'object' || stmt === null) {
        throw new Error('Expected prepared D1 statement');
      }
      const runSync = syncRunners.get(stmt);
      if (!runSync) {
        throw new Error('Expected prepared D1 statement');
      }
      return runSync();
    })
  );

  const d1: D1DatabaseLike = {
    prepare(query: string) {
      return makeStatement(query);
    },
    async batch(statements: unknown[]) {
      return runBatchTransaction(statements);
    },
    async exec(query: string) {
      if (query.includes('\n')) {
        throw new Error('D1_EXEC_ERROR: multiline SQL is rejected by Cloudflare D1 exec()');
      }
      sqlite.exec(query);
      return { count: 1, duration: 0 };
    },
  };

  return {
    d1,
    sqlite,
    close() {
      sqlite.close();
    },
  };
}
