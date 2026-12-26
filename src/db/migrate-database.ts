import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/expo-sqlite/migrator";

import type { db } from "./client";
import migrations from "./migrations/migrations";

type Database = typeof db;

export const bundledMigrationCount = migrations.journal.entries.length;

/** How many migrations this database has applied, or null before the first launch creates the ledger. */
export function appliedMigrationCount(database: Pick<Database, "all">): number | null {
  try {
    // Drain migration reads: Expo raw get() leaves a cursor open that blocks schema changes.
    return database.all<{ count: number }>(sql`SELECT count(*) AS count FROM __drizzle_migrations`)[0]?.count ?? null;
  } catch {
    return null;
  }
}

export async function migrateDatabase(database: Database): Promise<void> {
  await migrate(database, migrations);
}
