import { Column, is, SQL, sql } from "drizzle-orm";
import type { AnySQLiteSelect } from "drizzle-orm/sqlite-core";
import { addDatabaseChangeListener } from "expo-sqlite";
import { useEffect, useState } from "react";

import { db } from "./client";

type LiveQuery = Pick<AnySQLiteSelect, "_" | "then" | "prepare" | "toSQL">;
type Rows<T> = T extends readonly (infer Row)[] ? readonly Readonly<Row>[] : never;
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

/**
 * Rows the app's one connection has changed since it opened. At an equal count a read would return the same rows, because
 * transactions are synchronous: no component can read inside one that later rolls back, which does not lower the count.
 */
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

let expressions = 0;
/**
 * The same SQL can name or decode its results differently, so the key holds the selected fields too. It cannot tell apart
 * two plain `select()`s joined to subqueries that differ only in how they decode a field.
 */
function describe(query: LiveQuery): { key: string; sql: string } {
  const { sql: text, params } = query.toSQL();
  const key = JSON.stringify([text, params, query._.selectedFields], (_name, value: unknown) => {
    if (is(value, Column)) return value.name;
    // An `sql` expression's decoder cannot be compared, so a query that selects one is never shared.
    return is(value, SQL) || is(value, SQL.Aliased) ? ++expressions : value;
  });
  return { key, sql: text };
}

function subscribe(query: LiveQuery, listener: Listener): () => void {
  let described: ReturnType<typeof describe>;
  try {
    described = describe(query);
  } catch (error) {
    listener({ ...NOTHING_READ, error: error as Error });
    return () => {};
  }
  const { key } = described;
  const read: SharedRead = reads.get(key) ?? { query, sql: described.sql, result: NOTHING_READ, listeners: new Set() };
  subscription ??= addDatabaseChangeListener(onChange);
  reads.set(key, read);
  read.listeners.add(listener);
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
 * The rows of a select, kept current. Mounted readers of the same query share one read, so nobody may change its rows, and
 * one read covers every row a transaction changed.
 */
export function useLiveQuery<T extends LiveQuery>(query: T, deps: unknown[]): LiveResult<Rows<Awaited<T>>> {
  const [result, setResult] = useState(NOTHING_READ);
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => subscribe(query, setResult), deps);
  return result as LiveResult<Rows<Awaited<T>>>;
}
