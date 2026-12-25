import { act, renderHook } from "@testing-library/react-native";

import type { RegionMuseum } from "@/lib/venue/venue-db";

import { useCityMuseums } from "./use-city-museums";

type Request = { query: never; args: { region: string; since?: number; museumIds?: string[] } };
let mockTable: RegionMuseum[];
let mockTableChanged: () => void;
jest.mock("@/lib/venue/venue-db", () => ({
  museumsInRegion: async () => mockTable,
  onVenueMetadataChange: (listener: () => void) => {
    mockTableChanged = listener;
    return () => {};
  },
}));
jest.mock("@/lib/social/use-query-refresh", () => ({
  useQueryBatchRefresh: () => ({ refreshing: false, refresh: jest.fn() }),
}));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));
// The server's live answers: what the table's version gets wrong, and the museums it lists when asked by ID.
let mockUnlisted: Record<number, string[] | null | Error>;
let mockListed: ((id: string) => boolean) | undefined;
let mockAsked: Request["args"][];
jest.mock("convex/react", () => ({
  useQueries: (requests: Record<string, Request>) => {
    mockAsked =
      Object.values(requests).length > 0 ? [...mockAsked, ...Object.values(requests).map((r) => r.args)] : mockAsked;
    return Object.fromEntries(
      Object.entries(requests).map(([key, { args }]) => [
        key,
        args.museumIds ? mockListed && args.museumIds.filter(mockListed) : mockUnlisted[args.since!],
      ]),
    );
  },
}));

const museum = (index: number, over: Partial<RegionMuseum> = {}): RegionMuseum => ({
  id: `m${index}` as RegionMuseum["id"],
  key: `m${index}`,
  name: `Museo ${index}`,
  lat: 41.9,
  lng: 12.5,
  website: null,
  region: "country:IT",
  tableVersion: 7,
  fromJournal: 0,
  ...over,
});
const all = (except: number[] = []) =>
  mockTable.map((row) => row.id).filter((id) => !except.some((i) => id === `m${i}`));

async function openCity() {
  const view = await renderHook(() => useCityMuseums("country:IT"));
  await act(async () => {});
  return {
    shown: () => view.result.current.museums.map((row) => row.id),
    /** What the server is asked now, once per question. */
    asked: async () => {
      mockAsked = [];
      await view.rerender(undefined);
      return mockAsked;
    },
    answer: () => view.rerender(undefined),
    changeTable: (table: RegionMuseum[]) =>
      act(async () => {
        mockTable = table;
        mockTableChanged();
      }),
  };
}

beforeEach(() => {
  mockTable = Array.from({ length: 250 }, (_, index) => museum(index));
  mockUnlisted = { 7: [] };
  mockListed = () => true;
  mockAsked = [];
});

it("asks once which of a country's museums to leave out, and by ID only about those the journal wrote", async () => {
  mockTable[10] = museum(10, { fromJournal: 1 });
  mockTable[11] = museum(11, { fromJournal: 1 });
  mockUnlisted = { 7: ["m3", "elsewhere"] };
  mockListed = (id) => id !== "m11";
  const city = await openCity();
  expect(city.shown()).toEqual(all([3, 11]));
  expect(await city.asked()).toEqual([
    { region: "country:IT", since: 7 },
    { region: "country:IT", museumIds: ["m10", "m11"] },
  ]);
});

it("takes a museum off as soon as the server hides it", async () => {
  const city = await openCity();
  expect(city.shown()).toEqual(all());
  mockUnlisted = { 7: ["m200"] };
  await city.answer();
  expect(city.shown()).toEqual(all([200]));
});

it.each([
  ["the table is too old for one answer", null],
  ["the server does not know the question yet", new Error("Could not find public function")],
])("asks about every museum by ID when %s", async (_, answer) => {
  mockUnlisted = { 7: answer };
  mockListed = (id) => id !== "m3";
  const city = await openCity();
  expect(city.shown()).toEqual(all([3]));
  const asked = (await city.asked()).filter((args) => args.museumIds);
  expect(asked.map((args) => args.museumIds!.length)).toEqual([100, 100, 50]);
});

it("shows no museum the server has not answered for, as when offline or after the table moves on", async () => {
  mockTable[10] = museum(10, { fromJournal: 1 });
  mockUnlisted = {};
  mockListed = undefined;
  const city = await openCity();
  expect(city.shown()).toEqual([]);
  mockUnlisted = { 7: [] };
  await city.answer();
  expect(city.shown()).toEqual(all([10]));
  mockListed = () => true;
  await city.answer();
  expect(city.shown()).toEqual(all());

  await city.changeTable(mockTable.map((row) => ({ ...row, tableVersion: 8 })));
  expect(city.shown()).toEqual(["m10"]);
  mockUnlisted = { 8: ["m5"] };
  await city.answer();
  expect(city.shown()).toEqual(all([5]));
});
