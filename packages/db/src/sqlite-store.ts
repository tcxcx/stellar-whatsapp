import { createD1HarnessStore, type D1DatabaseLike } from './d1-store';
import { createSqliteBackedD1Shim } from './d1-test-shim';
import { isDuplicateColumnError } from './row-mappers';
import { SCHEMA_DDL_STATEMENTS, SCHEMA_MIGRATION_ALTER_STATEMENTS } from './schema';
import type { HarnessStore } from './store';

export function createSqliteHarnessStore(
  dbPath = ':memory:'
): HarnessStore & { readonly d1: D1DatabaseLike; close(): void } {
  const { d1, sqlite, close } = createSqliteBackedD1Shim(dbPath);
  try {
    sqlite.exec('PRAGMA journal_mode = WAL;');
    for (const ddl of SCHEMA_DDL_STATEMENTS) {
      sqlite.exec(ddl);
    }
    for (const alterSql of SCHEMA_MIGRATION_ALTER_STATEMENTS) {
      try {
        sqlite.exec(alterSql);
      } catch (error) {
        if (!isDuplicateColumnError(error)) {
          throw error;
        }
      }
    }
  } catch (error) {
    close();
    throw error;
  }

  const store = createD1HarnessStore(d1);
  return {
    ...store,
    d1,
    close,
  };
}
