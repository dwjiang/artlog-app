import Database from "better-sqlite3";
import type { SQLiteDatabase } from "expo-sqlite";

import { MUSEUM_SEARCH_LIMIT, searchVenues } from "./search-venues";

jest.mock("./venue-db", () => {
  const listeners = new Set<() => void>();
  return {
    onVenueMetadataChange: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    venueMetadataChanged: () => {
      for (const listener of listeners) listener();
    },
  };
});
const { venueMetadataChanged } = jest.requireMock<{ venueMetadataChanged: () => void }>("./venue-db");
let sql: Database.Database;
let db: SQLiteDatabase;
beforeEach(() => {
  sql = new Database(":memory:");
  sql.exec(
    "CREATE TABLE venues (id TEXT PRIMARY KEY, name TEXT, city TEXT, country TEXT, region TEXT, excludedFromDiscovery INTEGER NOT NULL DEFAULT 0)",
  );
  const insert = sql.prepare("INSERT INTO venues (id, name, city, country, region) VALUES (?, ?, ?, ?, 'new-york')");
  insert.run("orsay", "Musée d’Orsay", "Paris", "FR");
  sql
    .prepare("INSERT INTO venues (id, name, city, country, region) VALUES ('met', 'The Met', NULL, NULL, 'new-york')")
    .run();
  insert.run("literal", "100% Museum", "London", "GB");
  for (let i = 0; i < 40; i++) {
    insert.run(`other-${i}`, `Museum ${i}`, "New York", "US");
  }
  db = {
    execAsync: async (query: string) => {
      sql.exec(query);
    },
    runAsync: async (query: string, ...args: unknown[]) => sql.prepare(query).run(...args),
    getAllAsync: async (query: string, ...args: unknown[]) => sql.prepare(query).all(...args),
  } as unknown as SQLiteDatabase;
});
afterEach(() => sql.close());

it("finds accent-insensitive museum names, city words, and prefixes", async () => {
  expect((await searchVenues("o", db)).map((row) => row.id)).toEqual(["orsay"]);
  expect((await searchVenues("musee par", db)).map((row) => row.id)).toEqual(["orsay"]);
  expect(await searchVenues("new york", db)).toHaveLength(MUSEUM_SEARCH_LIMIT);
  expect((await searchVenues("met new york", db)).map((row) => row.id)).toEqual(["met"]);
});

it("bounds result size and rejects invalid queries without executing SQL", async () => {
  expect(await searchVenues("museum", db)).toHaveLength(MUSEUM_SEARCH_LIMIT);
  expect(await searchVenues("x".repeat(101), db)).toEqual([]);
  expect((await searchVenues('%_ OR "*', db)).map((row) => row.id)).toEqual(["orsay"]);
});

it("hides excluded venues even when a search index predates their withdrawal", async () => {
  sql.prepare("UPDATE venues SET excludedFromDiscovery = 1 WHERE id = 'literal'").run();
  expect(await searchVenues("100", db)).toEqual([]);
  expect((await searchVenues("musee", db)).map((row) => row.id)).toEqual(["orsay"]);
  sql.prepare("UPDATE venues SET excludedFromDiscovery = 1 WHERE id = 'orsay'").run();
  expect(await searchVenues("musee", db)).toEqual([]);
});

function rename(id: string, name: string) {
  sql.prepare("INSERT OR REPLACE INTO venues (id, name, region) VALUES (?, ?, 'new-york')").run(id, name);
  venueMetadataChanged();
}

it("ranks museums by the names they have now, not by names they had earlier in the session", async () => {
  rename("alpha", "Alpha Alpha Beta");
  rename("beta", "Alpha Beta Beta");
  rename("only-beta", "Beta");
  const ranked = async () => (await searchVenues("alpha beta", db)).map((row) => row.id);
  // The rarer word counts for more.
  expect(await ranked()).toEqual(["alpha", "beta"]);
  for (const name of ["Alpha One", "Alpha Two", "Alpha Three", "Gamma"]) {
    rename("other-1", name);
    await ranked();
  }
  expect(await ranked()).toEqual(["alpha", "beta"]);
});

// Like expo-sqlite: each call is a native round trip, and a read prepares its statement before stepping it.
function nativeConnection(): SQLiteDatabase {
  const roundTrip = () => new Promise((resolve) => setTimeout(resolve, 0));
  return {
    execAsync: async (query: string) => {
      await roundTrip();
      sql.exec(query);
    },
    runAsync: async (query: string, ...args: unknown[]) => {
      await roundTrip();
      return sql.prepare(query).run(...args);
    },
    getAllAsync: async (query: string, ...args: unknown[]) => {
      await roundTrip();
      const statement = sql.prepare(query);
      await roundTrip();
      return statement.all(...args);
    },
  } as unknown as SQLiteDatabase;
}

it("indexes each museum once for searches that arrive together", async () => {
  const connection = nativeConnection();
  const together = async (...queries: string[]) => {
    const found = await Promise.all(queries.map((query) => searchVenues(query, connection)));
    return found.map((rows) => rows.map((row) => row.id));
  };
  expect(await together("musee", "met")).toEqual([["orsay"], ["met"]]);
  rename("literal", "Harbor Museum");
  expect(await together("harbor", "musee", "100")).toEqual([["literal"], ["orsay"], []]);
});

it("finds a museum that changes at any moment of an index update", async () => {
  const connection = nativeConnection();
  for (let turns = 0; turns < 10; turns++) {
    rename("met", `Met ${turns}`);
    const running = searchVenues("musee", connection);
    for (let i = 0; i < turns; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    rename("literal", `Harbor${turns}`);
    expect((await running).map((row) => row.id)).toEqual(["orsay"]);
    expect((await searchVenues(`harbor${turns}`, connection)).map((row) => row.id)).toEqual(["literal"]);
  }
});

it("indexes only the museum that changed, not every museum again", async () => {
  const writes = jest.spyOn(db, "runAsync");
  await searchVenues("harbor", db);
  rename("literal", "Harbor Museum");
  expect((await searchVenues("harbor", db)).map((row) => row.id)).toEqual(["literal"]);
  const indexed = await Promise.all(writes.mock.results.map((write) => write.value));
  expect(indexed.map(({ changes }) => changes)).toEqual([43, 1]);
});

it("builds the index again for a search that was waiting on a build that failed", async () => {
  const exec = db.execAsync;
  db.execAsync = jest.fn().mockRejectedValueOnce(new Error("disk I/O error")).mockImplementation(exec);
  const failed = searchVenues("musee", db);
  const waiting = searchVenues("musee", db);
  await expect(failed).rejects.toThrow("disk I/O error");
  expect((await waiting).map((row) => row.id)).toEqual(["orsay"]);

  const run = db.runAsync;
  jest.spyOn(db, "runAsync").mockImplementationOnce(async (query: string, ...args: unknown[]) => {
    await run(query, ...(args as never[]));
    throw new Error("disk I/O error");
  });
  rename("literal", "Harbor Museum");
  await expect(searchVenues("harbor", db)).rejects.toThrow("disk I/O error");
  expect((await searchVenues("harbor", db)).map((row) => row.id)).toEqual(["literal"]);
});
