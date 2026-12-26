import type { SQLiteBindParams, SQLiteDatabase, SQLiteStatement } from "expo-sqlite";

const KEPT_STATEMENTS = 64;

/**
 * The database for Drizzle's driver, which prepares a statement for every query and never finalizes one, while
 * expo-sqlite keeps each until the database closes. Here a query with the same SQL runs the same statement, and the one
 * unused for longest is finalized. A caller may hold its statement for longer than that, so each run looks it up again.
 */
export function withKeptStatements(database: SQLiteDatabase): SQLiteDatabase {
  const kept = new Map<string, SQLiteStatement>();

  function statement(source: string): SQLiteStatement {
    const current = kept.get(source) ?? database.prepareSync(source);
    kept.delete(source);
    kept.set(source, current);
    for (const [oldest, unused] of kept) {
      if (kept.size <= KEPT_STATEMENTS) break;
      kept.delete(oldest);
      try {
        unused.finalizeSync();
      } catch {
        // SQLite finalizes the statement and reports the failure of its last run again; that run's caller already has it.
      }
    }
    return current;
  }

  return Object.create(database, {
    prepareSync: {
      value: (source: string) => {
        statement(source);
        return {
          executeSync: (params: SQLiteBindParams) => statement(source).executeSync(params),
          executeForRawResultSync: (params: SQLiteBindParams) => statement(source).executeForRawResultSync(params),
        };
      },
    },
  });
}
