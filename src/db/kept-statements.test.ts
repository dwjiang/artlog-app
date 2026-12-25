/** @jest-environment node */
import Database from "better-sqlite3";
import { eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/expo-sqlite";
import type { SQLiteDatabase } from "expo-sqlite";

import { withKeptStatements } from "./kept-statements";
import { settings } from "./schema";

/** Real SQLite behind the part of expo-sqlite that Drizzle calls; counts the statements that are still in memory. */
function open() {
  const sqlite = new Database(":memory:");
  sqlite.exec("CREATE TABLE settings (key text PRIMARY KEY, value text NOT NULL)");
  const statements = { prepared: 0, alive: 0 };
  const database = {
    prepareSync(source: string) {
      const native = sqlite.prepare<unknown[]>(source);
      statements.prepared += 1;
      statements.alive += 1;
      let finalized = false;
      let failure: unknown;
      const execute = (params: unknown[], raw: boolean) => {
        if (finalized) throw new Error("Access to closed resource");
        failure = undefined;
        try {
          if (!native.reader) return native.run(...params);
          const rows = (raw ? native.raw() : native).all(...params);
          return { getAllSync: () => rows, getFirstSync: () => rows[0] ?? null };
        } catch (error) {
          failure = error;
          throw error;
        }
      };
      return {
        executeSync: (params: unknown[]) => execute(params, false),
        executeForRawResultSync: (params: unknown[]) => execute(params, true),
        // Like sqlite3_finalize, reports a failed last run once more.
        finalizeSync() {
          finalized = true;
          statements.alive -= 1;
          if (failure) throw failure;
        },
      };
    },
  };
  return { db: drizzle(withKeptStatements(database as unknown as SQLiteDatabase)), statements };
}

const value = (db: ReturnType<typeof open>["db"], key: string) =>
  db.select().from(settings).where(eq(settings.key, key)).get()?.value;

/** Runs more different queries than are kept, so every earlier statement is finalized. */
function pushOut(db: ReturnType<typeof open>["db"]) {
  for (let size = 1; size <= 100; size += 1) {
    const keys = Array.from({ length: size }, (_, index) => `other-${index}`);
    db.select().from(settings).where(inArray(settings.key, keys)).all();
  }
}

it("runs repeated queries on one statement, each with its own values", () => {
  const { db, statements } = open();
  for (let index = 0; index < 500; index += 1) {
    db.transaction((tx) =>
      tx
        .insert(settings)
        .values({ key: `key-${index}`, value: `${index}` })
        .run(),
    );
    expect(value(db, `key-${index}`)).toBe(`${index}`);
  }
  // begin, insert, commit and select
  expect(statements.prepared).toBe(4);
});

it("keeps a bounded number of statements however many different queries run", () => {
  const { db, statements } = open();
  pushOut(db);
  expect(statements.prepared).toBeGreaterThan(64);
  expect(statements.alive).toBe(64);
});

it("still runs a prepared query whose statement was finalized meanwhile", () => {
  const { db } = open();
  const all = db.select().from(settings).prepare();
  const one = db
    .select()
    .from(settings)
    .where(eq(settings.key, sql.placeholder("key")))
    .prepare();
  db.insert(settings).values({ key: "units", value: "metric" }).run();
  pushOut(db);
  expect(all.all()).toEqual([{ key: "units", value: "metric" }]);
  expect(one.get({ key: "units" })).toEqual({ key: "units", value: "metric" });
});

it("sees a table as it is after a migration changed it", () => {
  const { db } = open();
  const columns = () => db.all<{ name: string }>(sql`PRAGMA table_info(settings)`).map((column) => column.name);
  expect(columns()).toEqual(["key", "value"]);
  db.run(sql`ALTER TABLE settings ADD COLUMN note text`);
  expect(columns()).toEqual(["key", "value", "note"]);
});

it("reports a failed query to its caller only", () => {
  const { db } = open();
  const add = () => db.insert(settings).values({ key: "units", value: "metric" }).run();
  add();
  expect(add).toThrow("UNIQUE constraint failed");
  expect(() => pushOut(db)).not.toThrow();
  expect(() => db.run(sql`SELECT * FROM missing`)).toThrow("Failed to run the query");
  expect(value(db, "units")).toBe("metric");
});
