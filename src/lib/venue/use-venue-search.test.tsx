import { act, renderHook, waitFor } from "@testing-library/react-native";
import Database from "better-sqlite3";
import type { SQLiteDatabase } from "expo-sqlite";

import { shownVenueSearch, useVenueSearch } from "./use-venue-search";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("@/lib/venue-asset", () => ({ bundledVenueAsset: 1 }));
jest.mock("./venue-db", () => ({
  ...jest.requireActual("./venue-db"),
  openVenueDb: async () => mockDb,
}));
const mockSearchByName = jest.fn();
jest.mock("../../../modules/poi-search/src", () => ({
  getPoiSearch: () => ({ searchByName: (...args: unknown[]) => mockSearchByName(...args) }),
}));

let sql: Database.Database;
let mockDb: SQLiteDatabase;
const excluded = { name: "Computer History Museum", lat: 37.4144, lng: -122.077, category: "museum" };
const gallery = { name: "Art Gallery", lat: 37.415, lng: -122.078, category: "artGallery" };

beforeEach(() => {
  mockSearchByName.mockReset();
  sql = new Database(":memory:");
  sql.exec(
    "CREATE TABLE venues (id TEXT, name TEXT, lat REAL, lng REAL, city TEXT, country TEXT, region TEXT, excludedFromDiscovery INTEGER)",
  );
  sql
    .prepare("INSERT INTO venues (id, name, lat, lng, excludedFromDiscovery) VALUES ('hidden', ?, ?, ?, 1)")
    .run(excluded.name, excluded.lat, excluded.lng);
  mockDb = {
    execAsync: async (query: string) => {
      sql.exec(query);
    },
    runAsync: async (query: string, ...args: unknown[]) => sql.prepare(query).run(...args),
    getAllAsync: async (query: string, ...args: unknown[]) => sql.prepare(query).all(...args),
  } as unknown as SQLiteDatabase;
});
afterEach(() => sql.close());

it("keeps excluded museums out of Apple Maps fallback results while retaining other places", async () => {
  mockSearchByName.mockResolvedValue([excluded, gallery]);
  const { result } = await renderHook(() => useVenueSearch(excluded.name, 0, {}));
  await waitFor(() => expect(result.current.search?.status).toBe("answered"));
  expect(result.current.search).toMatchObject({
    query: excluded.name,
    rows: [],
    places: [{ ...gallery, kind: "poi", manual: true }],
  });
});

it("returns an empty search when Apple Maps only finds excluded museums", async () => {
  mockSearchByName.mockResolvedValue([excluded]);
  const { result } = await renderHook(() => useVenueSearch(excluded.name, 0, {}));
  await waitFor(() => expect(result.current.search?.status).toBe("answered"));
  expect(result.current.search).toMatchObject({ rows: [], places: [] });
});

it("reports a museum-table failure without exposing unchecked Apple Maps places", async () => {
  mockSearchByName.mockImplementation(async () => {
    jest.spyOn(mockDb, "getAllAsync").mockRejectedValueOnce(new Error("database unavailable"));
    return [excluded, gallery];
  });
  const { result } = await renderHook(() => useVenueSearch(excluded.name, 0, {}));
  await waitFor(() => expect(result.current.search?.status).toBe("failed"));
  expect(result.current.search).toEqual({ status: "failed", query: excluded.name, failed: "venues" });
});

it("holds a new query pending with the previous answer until its own arrives, but not across a blank query or retry", async () => {
  const answers: ((places: unknown[]) => void)[] = [];
  mockSearchByName.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
  const { result, rerender } = await renderHook(({ query }: { query: string }) => useVenueSearch(query, 0, {}), {
    initialProps: { query: "Art Gallery" },
  });
  expect(result.current.search).toEqual({ status: "pending", query: "Art Gallery", previous: undefined });
  await waitFor(() => expect(answers).toHaveLength(1));
  await act(async () => answers[0]([gallery]));
  const first = { status: "answered", query: "Art Gallery", rows: [], places: [expect.objectContaining(gallery)] };
  expect(result.current.search).toEqual(first);

  await rerender({ query: "Art Galleryx" });
  expect(result.current.search).toEqual({ status: "pending", query: "Art Galleryx", previous: first });
  await waitFor(() => expect(answers).toHaveLength(2));
  await act(async () => answers[1]([]));
  const second = { status: "answered", query: "Art Galleryx", rows: [], places: [] };
  expect(result.current.search).toEqual(second);
  await rerender({ query: "Art Galleryxy" });
  expect(result.current.search).toEqual({ status: "pending", query: "Art Galleryxy", previous: second });

  await act(() => result.current.retry());
  expect(result.current.search).toEqual({ status: "pending", query: "Art Galleryxy", previous: undefined });
  await rerender({ query: " " });
  expect(result.current.search).toBeUndefined();
  await rerender({ query: "Art" });
  expect(result.current.search).toEqual({ status: "pending", query: "Art", previous: undefined });
});

it("shows the current answer, or while the next query is pending only earlier matches, never an earlier empty or failed answer", () => {
  const matches = {
    status: "answered" as const,
    query: "Art",
    rows: [],
    places: [{ ...gallery, kind: "poi" as const }],
  };
  const empty = { status: "answered" as const, query: "Artx", rows: [], places: [] };
  const failed = { status: "failed" as const, query: "Artx", failed: "places" as const };
  expect(shownVenueSearch(undefined)).toBeUndefined();
  expect(shownVenueSearch(empty)).toBe(empty);
  expect(shownVenueSearch(failed)).toBe(failed);
  expect(shownVenueSearch({ status: "pending", query: "Arty" })).toBeUndefined();
  expect(shownVenueSearch({ status: "pending", query: "Arty", previous: matches })).toBe(matches);
  expect(shownVenueSearch({ status: "pending", query: "Arty", previous: empty })).toBeUndefined();
  expect(shownVenueSearch({ status: "pending", query: "Arty", previous: failed })).toBeUndefined();
});
