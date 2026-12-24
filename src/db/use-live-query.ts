import { sql } from "drizzle-orm";
import type { AnySQLiteSelect } from "drizzle-orm/sqlite-core";
import { addDatabaseChangeListener } from "expo-sqlite";
import { useEffect, useState } from "react";

import { db } from "./client";

type LiveQuery = Pick<AnySQLiteSelect, "_" | "then" | "prepare" | "toSQL">;
type LiveResult<T> = { data: T; error?: Error; updatedAt?: Date };
type Listener = (result: LiveResult<unknown>) => void;
type SharedRead = {
  query: LiveQuery;
  sql: string;
  statement?: { all(): unknown };
  result: LiveResult<unknown>;
  /** `totalChanges` when `result` was read. */
  readAt?: number;
  /** The result every listener has; a listener that joined later may have a newer one. */
  published?: LiveResult<unknown>;
  listeners: Set<Listener>;
};

const NOTHING_READ: LiveResult<unknown> = { data: [] };
const reads = new Map<string, SharedRead>();
let subscription: ReturnType<typeof addDatabaseChangeListener> | undefined;

function prepareTotalChanges() {
  return db
    .select({ total: sql<number>`total_changes()` })
    .from(sql`(select 1)`)
    .prepare();
}
let totalChangesStatement: ReturnType<typeof prepareTotalChanges> | undefined;

/** Rows the app's one connection has changed since it opened: at an equal count, a read would return the same rows. */
function totalChanges(): number | undefined {
  try {
    totalChangesStatement ??= prepareTotalChanges();
    return totalChangesStatement.get()?.total;
  } catch {
    // The read then runs, fails on the same connection and reports the error.
    return undefined;
  }
}

function refresh(read: SharedRead, changes = totalChanges()) {
  if (changes !== undefined && read.readAt === changes) return;
  try {
    read.statement ??= read.query.prepare() as unknown as { all(): unknown };
    read.result = { data: read.statement.all(), updatedAt: new Date() };
    read.readAt = changes;
  } catch (error) {
    // `readAt` stays behind, so the next row event or the next reader to mount tries again.
    read.result = { ...read.result, error: error as Error };
  }
}

// SQLite reports every changed row on its own, after the statement or transaction that changed it has finished.
function onChange({ tableName }: { tableName: string }) {
  const affected = [...reads.values()].filter((read) => read.sql.includes(`"${tableName}"`));
  if (affected.length === 0) return;
  const changes = totalChanges();
  for (const read of affected) {
    refresh(read, changes);
    if (read.published === read.result) continue;
    read.published = read.result;
    for (const listener of read.listeners) listener(read.result);
  }
}

function subscribe(query: LiveQuery, listener: Listener): () => void {
  const { sql: text, params } = query.toSQL();
  // The same SQL can name its results differently.
  const key = JSON.stringify([text, params, Object.keys(query._.selectedFields)]);
  const read: SharedRead = reads.get(key) ?? { query, sql: text, result: NOTHING_READ, listeners: new Set() };
  reads.set(key, read);
  read.listeners.add(listener);
  subscription ??= addDatabaseChangeListener(onChange);
  refresh(read);
  listener(read.result);
  return () => {
    read.listeners.delete(listener);
    if (read.listeners.size === 0) reads.delete(key);
    if (reads.size > 0) return;
    subscription?.remove();
    subscription = undefined;
  };
}

/**
 * The rows of a select, kept current. Mounted readers of the same query share one read, and one read covers every row a
 * transaction changed. The rows are shared, so callers must not modify them.
 */
export function useLiveQuery<T extends LiveQuery>(query: T, deps: unknown[]): LiveResult<Awaited<T>> {
  const [result, setResult] = useState(NOTHING_READ);
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => subscribe(query, setResult), deps);
  return result as LiveResult<Awaited<T>>;
}
