import { act, renderHook } from "@testing-library/react-native";
import { eq, sql } from "drizzle-orm";

import { db } from "@/db/client";
import { enqueuePendingScan, pendingScansQuery } from "@/db/repos/pending-scans";
import { insertSavedWork, listSavedWorks, selectSavedWork } from "@/db/repos/saved-works";
import { getSetting, setSetting } from "@/db/repos/settings";
import { artworkPhotos, pendingScans, savedWorks, settings } from "@/db/schema";

import { useLiveQuery } from "./use-live-query";

jest.mock("@/db/client", () => ({ db: jest.requireActual("@/db/test-db").createTestDatabase() }));
const mockListeners = new Set<(event: { tableName: string }) => void>();
jest.mock("expo-sqlite", () => ({
  addDatabaseChangeListener: (listener: (event: { tableName: string }) => void) => {
    mockListeners.add(listener);
    return { remove: () => mockListeners.delete(listener) };
  },
}));

/** Expo SQLite's events for a finished write: one per changed row, each delivered as its own task. */
async function rowEvents(tableName: string, count = 1) {
  for (let row = 0; row < count; row++) {
    await act(() => {
      for (const listener of mockListeners) listener({ tableName });
    });
  }
}
const save = (localId: string, owner = "account:a") =>
  insertSavedWork({ localId, title: localId, artist: "Artist", savedAt: 1 }, owner);
const useWorks = (owner = "account:a") => useLiveQuery(listSavedWorks(owner), [owner]);
const titles = (works: readonly { title: string }[]) => works.map((work) => work.title).sort();

beforeEach(async () => {
  for (const table of [artworkPhotos, savedWorks, pendingScans, settings]) await db.delete(table);
});
afterEach(() => jest.restoreAllMocks());

it("reads once for every component showing the same rows, however many rows a transaction changed", async () => {
  const renders = jest.fn();
  const card = await renderHook(() => {
    const works = useWorks();
    renders(works.data);
    return works;
  });
  const list = await renderHook(() => useWorks());
  renders.mockClear();
  db.transaction(() => {
    for (let index = 0; index < 50; index++) void save(`work-${index}`);
  });
  await rowEvents("savedWorks", 50);

  expect(card.result.current.data).toHaveLength(50);
  expect(list.result.current.data).toBe(card.result.current.data);
  expect(renders).toHaveBeenCalledTimes(1);
});

it("shows a write to a screen that opens before the write is announced, without redrawing the others early", async () => {
  await save("old");
  const home = await renderHook(() => useWorks());
  const before = home.result.current;
  await save("new");
  const opened = await renderHook(() => useWorks());

  expect(titles(opened.result.current.data)).toEqual(["new", "old"]);
  expect(home.result.current).toBe(before);

  await rowEvents("savedWorks");
  expect(home.result.current).toBe(opened.result.current);
});

it("leaves mounted rows alone when only another table changed", async () => {
  await save("a");
  const works = await renderHook(() => useWorks());
  const before = works.result.current;
  await setSetting("units", "metric");
  await rowEvents("settings");
  await renderHook(() => useWorks());
  await rowEvents("settings");

  expect(works.result.current).toBe(before);
});

it("follows the tables a query joins", async () => {
  const owner = "account:a";
  await enqueuePendingScan(
    {
      localId: "scan",
      photoPath: "p.jpg",
      cropPath: "c.jpg",
      vector: [],
      descriptors: new ArrayBuffer(0),
      keypoints: new ArrayBuffer(0),
      modelVersion: "m",
      attemptModelVersion: "m",
      capturedAt: 1,
      createdAt: 1,
    },
    owner,
  );
  const scans = await renderHook(() => useLiveQuery(pendingScansQuery(owner), [owner]));
  expect(scans.result.current.data).toHaveLength(1);
  await save("work");
  db.insert(artworkPhotos).values({ owner, localId: "scan", savedLocalId: "work", kind: "full", capturedAt: 1 }).run();
  await rowEvents("artworkPhotos");

  expect(scans.result.current.data).toEqual([]);
});

it("switches to another account's rows, and forgets the first account's", async () => {
  await save("mine", "account:a");
  await save("theirs", "account:b");
  const works = await renderHook(({ owner }: { owner: string }) => useWorks(owner), {
    initialProps: { owner: "account:a" },
  });
  await works.rerender({ owner: "account:b" });
  expect(titles(works.result.current.data)).toEqual(["theirs"]);

  const before = works.result.current;
  await db.delete(savedWorks).where(eq(savedWorks.owner, "account:a"));
  await rowEvents("savedWorks");
  expect(works.result.current.data).toEqual(before.data);

  await works.unmount();
  expect(mockListeners.size).toBe(0);
});

it("keeps two works' rows apart, and keeps one current after the other closes", async () => {
  await save("first");
  await save("second");
  const useWork = (localId: string) => useLiveQuery(selectSavedWork(localId, "account:a"), [localId]);
  const first = await renderHook(() => useWork("first"));
  const closing = await renderHook(() => useWork("first"));
  const second = await renderHook(() => useWork("second"));
  expect(titles(first.result.current.data)).toEqual(["first"]);
  expect(titles(second.result.current.data)).toEqual(["second"]);

  await closing.unmount();
  await db.update(savedWorks).set({ title: "Renamed" }).where(eq(savedWorks.localId, "first"));
  await rowEvents("savedWorks");
  expect(titles(first.result.current.data)).toEqual(["Renamed"]);
});

it("ends on the stored rows after a rolled-back transaction", async () => {
  await save("kept");
  const works = await renderHook(() => useWorks());
  expect(() =>
    db.transaction(() => {
      void save("undone");
      throw new Error("Interrupted");
    }),
  ).toThrow("Interrupted");
  await rowEvents("savedWorks");

  expect(titles(works.result.current.data)).toEqual(["kept"]);
});

it("keeps the rows beside a failed read, and recovers with the write's next event or a reopened screen", async () => {
  await save("a");
  const query = listSavedWorks("account:a");
  const works = await renderHook(() => useLiveQuery(query, []));
  const failure = new Error("disk I/O error");
  const statement = jest.spyOn(Object.getPrototypeOf(query.prepare()), "all");
  const failRead = () =>
    statement.mockImplementationOnce(() => {
      throw failure;
    });
  await save("b");
  failRead();
  await rowEvents("savedWorks");
  expect(works.result.current).toMatchObject({ error: failure, data: [{ title: "a" }] });

  const reopened = await renderHook(() => useWorks());
  expect(reopened.result.current.error).toBeUndefined();
  expect(titles(reopened.result.current.data)).toEqual(["a", "b"]);

  await save("c");
  failRead();
  await rowEvents("savedWorks", 2);
  expect(works.result.current.error).toBeUndefined();
  expect(works.result.current).toBe(reopened.result.current);
  expect(titles(works.result.current.data)).toEqual(["a", "b", "c"]);
});

it("gives each query its own names and decoding, even when the SQL is the same", async () => {
  await setSetting("units", "metric");
  const raw = () => sql<string>`${settings.value}`;
  const queries = [
    db.select({ value: settings.value }).from(settings),
    db.select({ units: settings.value }).from(settings),
    db.select({ setting: { value: settings.value } }).from(settings),
    db.select({ setting: { units: settings.value } }).from(settings),
    db.select({ value: raw() }).from(settings),
    db.select({ value: raw().mapWith((value: string) => value.length) }).from(settings),
  ];
  const results = [];
  for (const query of queries) results.push(await renderHook(() => useLiveQuery(query, [])));

  expect(results.map((hook) => hook.result.current.data)).toEqual([
    [{ value: "metric" }],
    [{ units: "metric" }],
    [{ setting: { value: "metric" } }],
    [{ setting: { units: "metric" } }],
    [{ value: "metric" }],
    [{ value: 6 }],
  ]);
});

it("returns an error for a query it cannot describe, and recovers with the next query", async () => {
  await save("a");
  const works = await renderHook(
    ({ savedAt }: { savedAt: number | bigint }) =>
      useLiveQuery(
        db
          .select()
          .from(savedWorks)
          .where(sql`${savedWorks.savedAt} = ${savedAt}`),
        [savedAt],
      ),
    {
      initialProps: { savedAt: 1n as number | bigint },
    },
  );
  expect(works.result.current).toMatchObject({ error: expect.any(TypeError), data: [] });

  await works.rerender({ savedAt: 1 });
  expect(works.result.current.error).toBeUndefined();
  expect(titles(works.result.current.data)).toEqual(["a"]);
});

it("gives a newly opened screen the rows left after a delete that SQLite does not announce", async () => {
  await setSetting("units", "metric");
  const select = () => db.select().from(settings);
  await renderHook(() => useLiveQuery(select(), []));
  // An unfiltered delete truncates the table and emits no row events.
  await db.delete(settings);
  const reopened = await renderHook(() => useLiveQuery(select(), []));

  expect(await getSetting("units")).toBeUndefined();
  expect(reopened.result.current.data).toEqual([]);
});
