import { act, renderHook } from "@testing-library/react-native";

import { switchOwner } from "@/lib/account/owner-store";
import type { RegionMuseum } from "@/lib/venue/venue-db";

import { useCityMuseums } from "./use-city-museums";

type Request = { query: never; args: { region: string; since?: number; museumIds?: string[] } };
let mockTables: Record<string, RegionMuseum[] | Promise<RegionMuseum[]>>;
let mockTableChanged: (more: boolean) => void;
jest.mock("@/lib/venue/venue-db", () => ({
  museumsInRegion: async (region: string) => mockTables[region],
  onVenueMetadataChange: (listener: (more: boolean) => void) => {
    mockTableChanged = listener;
    return () => {};
  },
}));
const mockRefreshTable = jest.fn();
jest.mock("@/lib/venue/refresh", () => ({
  refreshVenueTableInBackground: (options: unknown) => mockRefreshTable(options),
}));
jest.mock("@/lib/social/use-query-refresh", () => ({
  useQueryBatchRefresh: () => ({ refreshing: false, refresh: jest.fn() }),
}));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));
// The server's live answers: what each table version gets wrong, and the museums it lists when asked by ID.
let mockUnlisted: Record<number, string[] | null | Error>;
let mockListed: ((id: string) => boolean) | Error | undefined;
let mockAsked: Request["args"][];
jest.mock("convex/react", () => ({
  useQueries: (requests: Record<string, Request>) => {
    mockAsked =
      Object.values(requests).length > 0 ? [...mockAsked, ...Object.values(requests).map((r) => r.args)] : mockAsked;
    return Object.fromEntries(
      Object.entries(requests).map(([key, { args }]) => [
        key,
        !args.museumIds
          ? mockUnlisted[args.since!]
          : typeof mockListed === "function"
            ? args.museumIds.filter(mockListed)
            : mockListed,
      ]),
    );
  },
}));

const ITALY = "country:IT";
const museum = (index: number, over: Partial<RegionMuseum> = {}): RegionMuseum => ({
  id: `m${index}` as RegionMuseum["id"],
  key: `m${index}`,
  name: `Museo ${index}`,
  lat: 41.9,
  lng: 12.5,
  website: null,
  region: ITALY,
  tableVersion: 7,
  fromJournal: 0,
  ...over,
});
const museums = (count: number, over?: Partial<RegionMuseum>) =>
  Array.from({ length: count }, (_, index) => museum(index, over));
const ids = (count: number, except: number[] = []) =>
  museums(count).flatMap(({ id }, index) => (except.includes(index) ? [] : [id]));

async function openCity() {
  let counts: number[] = [];
  const view = await renderHook(
    ({ cityId }: { cityId: string }) => {
      const city = useCityMuseums(cityId);
      counts.push(city.museums.length);
      return city;
    },
    { initialProps: { cityId: ITALY } },
  );
  await act(async () => {});
  let cityId = ITALY;
  return {
    shown: () => view.result.current.museums.map((row) => row.id),
    /** The shortest list drawn since this was last called. */
    shortest: () => {
      const shortest = Math.min(...counts);
      counts = [];
      return shortest;
    },
    /** What the server is asked now, once per question. */
    asked: async () => {
      mockAsked = [];
      await view.rerender({ cityId });
      return mockAsked;
    },
    answer: () => view.rerender({ cityId }),
    moveTo: async (next: string) => {
      cityId = next;
      await view.rerender({ cityId });
      await act(async () => {});
    },
    changeTable: (table: RegionMuseum[], { more = false } = {}) =>
      act(async () => {
        mockTables[ITALY] = table;
        mockTableChanged(more);
      }),
  };
}

beforeEach(() => {
  mockTables = { [ITALY]: museums(250) };
  mockUnlisted = { 7: [] };
  mockListed = () => true;
  mockAsked = [];
  mockRefreshTable.mockClear();
  switchOwner("account:a", "scope-a");
});

it("asks once which of a country's museums to leave out, and by ID only about those the journal wrote", async () => {
  mockTables[ITALY] = museums(250).map((row, index) => ({ ...row, fromJournal: index === 10 || index === 11 ? 1 : 0 }));
  mockUnlisted = { 7: ["m3", "elsewhere"] };
  mockListed = (id) => id !== "m11";
  const city = await openCity();
  expect(city.shown()).toEqual(ids(250, [3, 11]));
  expect(await city.asked()).toEqual([
    { region: ITALY, since: 7 },
    { region: ITALY, museumIds: ["m10", "m11"] },
  ]);
  expect(mockRefreshTable).not.toHaveBeenCalled();
});

it("takes a museum off as soon as the server hides it", async () => {
  const city = await openCity();
  expect(city.shown()).toEqual(ids(250));
  mockUnlisted = { 7: ["m200"] };
  await city.answer();
  expect(city.shown()).toEqual(ids(250, [200]));
});

it.each([
  ["the table is too old for one answer, and has the table refreshed", null, 1],
  ["the server does not know the question yet", new Error("Could not find public function"), 0],
])("asks about every museum by ID when %s", async (_, answer, refreshes) => {
  mockUnlisted = { 7: answer };
  mockListed = (id) => id !== "m3";
  const city = await openCity();
  expect(city.shown()).toEqual(ids(250, [3]));
  const asked = (await city.asked()).filter((args) => args.museumIds);
  expect(asked.map((args) => args.museumIds!.length)).toEqual([100, 100, 50]);
  expect(mockRefreshTable).toHaveBeenCalledTimes(refreshes);
});

it("shows no museum before the server has answered, as when offline", async () => {
  mockUnlisted = {};
  const city = await openCity();
  expect(city.shown()).toEqual([]);
  mockUnlisted = { 7: null };
  mockListed = undefined;
  await city.answer();
  expect(city.shown()).toEqual([]);
});

it("keeps the list, still live, while its table is refreshed and until the server has answered for the new one", async () => {
  mockUnlisted = { 7: null };
  const city = await openCity();
  city.shortest();

  await city.changeTable(museums(250, { tableVersion: 8 }), { more: true });
  expect((await city.asked()).filter((args) => args.since)).toEqual([{ region: ITALY, since: 7 }]);

  await city.changeTable(museums(249, { tableVersion: 9 }));
  mockListed = (id) => id !== "m20";
  await city.answer();
  expect(city.shown()).toEqual(ids(250, [20]));

  mockUnlisted = { 7: null, 9: ["m5"] };
  await city.answer();
  expect(city.shown()).toEqual(ids(249, [5]));
  expect(await city.asked()).toEqual([{ region: ITALY, since: 9 }]);
  expect(city.shortest()).toBe(248);
});

describe("when the open table becomes too old for one answer", () => {
  async function openThenOutdate() {
    const city = await openCity();
    city.shortest();
    mockUnlisted = { 7: null };
    mockListed = undefined;
    await city.answer();
    expect((await city.asked()).filter((args) => args.museumIds)).toHaveLength(3);
    return city;
  }

  it("keeps the list, 250 museums throughout, until the server has checked every one", async () => {
    const city = await openThenOutdate();
    expect(city.shown()).toEqual(ids(250));
    mockListed = () => true;
    await city.answer();
    expect(city.shown()).toEqual(ids(250));
    expect(city.shortest()).toBe(250);
  });

  it("takes off a museum hidden at that moment once the server has checked every one", async () => {
    const city = await openThenOutdate();
    mockListed = (id) => id !== "m5";
    await city.answer();
    expect(city.shown()).toEqual(ids(250, [5]));
    mockListed = undefined;
    await city.changeTable(museums(250, { tableVersion: 8 }));
    expect(city.shown()).toEqual(ids(250, [5]));
  });

  it("drops the list when that check fails, or the city or account changes before it is done", async () => {
    let city = await openThenOutdate();
    mockListed = new Error("server error");
    await city.answer();
    expect(city.shown()).toEqual([]);
    mockListed = undefined;
    await city.answer();
    expect(city.shown()).toEqual([]);

    mockUnlisted = { 7: [] };
    city = await openThenOutdate();
    await act(async () => switchOwner("account:b", "scope-b"));
    expect(city.shown()).toEqual([]);
    await act(async () => switchOwner("account:a", "scope-a"));
    expect(city.shown()).toEqual([]);

    mockUnlisted = { 7: [] };
    city = await openThenOutdate();
    mockTables["country:MC"] = [museum(900, { region: "country:MC" })];
    await city.moveTo("country:MC");
    expect(city.shown()).toEqual([]);
    await city.moveTo(ITALY);
    expect(city.shown()).toEqual([]);
  });
});

it("keeps the list while the server checks a museum the visit sync wrote, and leaves out one it had hidden", async () => {
  mockTables[ITALY] = museums(249);
  const city = await openCity();
  mockListed = undefined;
  city.shortest();
  const synced = [
    ...museums(248),
    museum(248, { fromJournal: 1 }),
    // The table had dropped this one; a late sync answer put it back.
    museum(249, { fromJournal: 1 }),
  ];
  await city.changeTable(synced);
  expect(city.shown()).toEqual(ids(249));
  mockListed = (id) => id !== "m249";
  await city.answer();
  expect(city.shown()).toEqual(ids(249));
  expect(city.shortest()).toBe(249);
});

it("has a table that is too old refreshed once for each version, and again when the city is opened again", async () => {
  mockTables["country:US"] = museums(1);
  mockUnlisted = { 7: null, 8: null };
  const city = await openCity();
  await city.answer();
  await city.changeTable(museums(250));
  expect(mockRefreshTable.mock.calls).toEqual([[{ behind: true }]]);

  // The refresh got one page further before it failed.
  await city.changeTable(museums(250, { tableVersion: 8 }));
  await city.answer();
  expect(mockRefreshTable).toHaveBeenCalledTimes(2);

  await city.moveTo("country:US");
  await city.moveTo(ITALY);
  expect(mockRefreshTable).toHaveBeenCalledTimes(3);
});

it("lists only the new city's museums after a move, asking about a small one by ID", async () => {
  const city = await openCity();
  let italyRead!: (table: RegionMuseum[]) => void;
  mockTables[ITALY] = new Promise((resolve) => (italyRead = resolve));
  let monacoRead!: (table: RegionMuseum[]) => void;
  mockTables["country:MC"] = new Promise((resolve) => (monacoRead = resolve));
  await act(async () => mockTableChanged(false));

  await city.moveTo("country:MC");
  expect(city.shown()).toEqual([]);
  expect(await city.asked()).toEqual([]);

  await act(async () => monacoRead([museum(900, { region: "country:MC" })]));
  await act(async () => italyRead(museums(250)));
  expect(city.shown()).toEqual(["m900"]);
  expect(await city.asked()).toEqual([{ region: "country:MC", museumIds: ["m900"] }]);
});
