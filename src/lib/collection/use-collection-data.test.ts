import { act, renderHook } from "@testing-library/react-native";

import type { ArtworkEncounter, ArtworkPhoto, SavedWork, Visit } from "@/db/schema";
import { visitSummaries } from "@/lib/journal/visit-summaries";
import { widgetCollection } from "@/lib/widgets/widget-collection";

import { scheduleRemoval, usePendingRemovals } from "./pending-removals";
import { useCollectionData } from "./use-collection-data";

const mockReads: Record<string, { data: unknown[]; updatedAt?: Date; error?: Error }> = {};
jest.mock("drizzle-orm/expo-sqlite", () => ({
  useLiveQuery: (query: string) => mockReads[query],
}));
jest.mock("@/db/repos/artwork-album", () => ({
  selectArtworkEncounters: () => "encounters",
  selectAllArtworkPhotos: () => "photos",
}));
jest.mock("@/db/repos/saved-works", () => ({
  listSavedWorks: () => "works",
  softDeleteSavedWork: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("@/db/repos/visits", () => ({ listVisits: () => "visits" }));
jest.mock("@/lib/account/owner-store", () => ({
  useLocalOwner: () => "account:a",
}));
jest.mock("@/lib/journal/use-venue-metadata", () => ({
  useVenueMetadata: () => ({ metadata: new Map(), ready: true }),
}));

beforeEach(() => {
  for (const key of ["encounters", "photos", "works", "visits"]) {
    mockReads[key] = { data: [], updatedAt: new Date() };
  }
});

it.each(["encounters", "photos"])("keeps collection counts pending until %s finish loading", async (key) => {
  mockReads[key].updatedAt = undefined;
  const view = await renderHook(useCollectionData);
  expect(view.result.current.loading).toBe(true);
  mockReads[key].updatedAt = new Date();
  await view.rerender({});
  expect(view.result.current.loading).toBe(false);
});

it.each(["encounters", "photos"])("ends loading and surfaces a failed %s read", async (key) => {
  const error = new Error("Local read failed");
  mockReads[key] = { data: [], error };
  const view = await renderHook(useCollectionData);
  expect(view.result.current.loading).toBe(false);
  expect(view.result.current.error).toBe(error);
});

it("counts each artwork's own photos and visits", async () => {
  const [owner, other] = ["account:a", "account:b"];
  mockReads.works.data = ["busy", "bare"].map((localId) => ({ owner, localId, deletedAt: null }));
  mockReads.photos.data = [
    { owner, savedLocalId: "busy" },
    { owner, savedLocalId: "gone" },
    { owner: other, savedLocalId: "busy" },
    { owner, savedLocalId: "busy" },
  ];
  mockReads.encounters.data = [
    { owner, savedLocalId: "busy", visitLocalId: "visit", deletedAt: null },
    { owner: other, savedLocalId: "bare", visitLocalId: "visit", deletedAt: null },
  ];
  const { result } = await renderHook(useCollectionData);
  expect(result.current.works).toEqual([
    expect.objectContaining({ localId: "busy", photoCount: 2, visitCount: 1 }),
    expect.objectContaining({ localId: "bare", photoCount: 0, visitCount: 0 }),
  ]);
});

type Rows = {
  owner: string;
  works: SavedWork[];
  photos: ArtworkPhoto[];
  encounters: ArtworkEncounter[];
  visits: Visit[];
};

/** Property reads `join` makes on a collection of `size` artworks, each with one photo and one visit link. */
async function rowReads(join: (rows: Rows) => unknown, size: number) {
  const owner = "account:a";
  let reads = 0;
  const table = <T>(count: number, row: (index: number) => object) =>
    Array.from({ length: count }, (_, index) => {
      const get = (target: object, key: PropertyKey) => {
        reads++;
        return Reflect.get(target, key) as unknown;
      };
      return new Proxy({ owner, deletedAt: null, ...row(index) }, { get }) as T;
    });
  await join({
    owner,
    works: table<SavedWork>(size, (index) => ({ localId: `save-${index}`, savedAt: index })),
    photos: table<ArtworkPhoto>(size, (index) => ({ savedLocalId: `save-${index}`, kind: "full", path: `${index}` })),
    encounters: table<ArtworkEncounter>(size, (index) => ({
      savedLocalId: `save-${index}`,
      visitLocalId: `visit-${index % 8}`,
    })),
    visits: table<Visit>(8, (index) => ({ localId: `visit-${index}`, venueId: "museum", visitedOn: "2026-09-22" })),
  });
  return reads;
}

it.each<[string, (rows: Rows) => unknown]>([
  [
    "collection",
    ({ owner: _, ...rows }) => {
      for (const [key, data] of Object.entries(rows)) mockReads[key].data = data;
      return renderHook(useCollectionData);
    },
  ],
  ["visits", (rows) => visitSummaries(rows.visits, rows.works, new Map(), rows.owner, rows.encounters)],
  [
    "widget",
    (rows) =>
      widgetCollection(rows.owner, rows.works, rows.visits, rows.encounters, rows.photos, { kind: "collection" }),
  ],
])("does work in step with the size of the collection for the %s", async (_name, join) => {
  // Four times the artworks is about four times the reads; matching every artwork with every row would be sixteen.
  expect(await rowReads(join, 400)).toBeLessThan(6 * (await rowReads(join, 100)));
});

it("keeps a removed artwork hidden after Undo expires while the live query catches up", async () => {
  jest.useFakeTimers();
  try {
    const work = {
      owner: "account:a",
      localId: "removed",
      title: "Water Lilies",
      deletedAt: null,
    } as SavedWork;
    const kept = { ...work, localId: "kept", title: "Irises" };
    mockReads.works.data = [work, kept];
    mockReads.visits.data = [
      {
        owner: work.owner,
        localId: "visit",
        venueId: "museum",
        visitedOn: "2026-09-22",
        timeZone: "UTC",
      },
    ];
    mockReads.encounters.data = [
      {
        owner: work.owner,
        visitLocalId: "visit",
        savedLocalId: work.localId,
        deletedAt: null,
      },
    ];
    const view = await renderHook(useCollectionData);
    const toast = await renderHook(usePendingRemovals);
    await act(() => scheduleRemoval(work));
    expect(view.result.current.works.map((row) => row.localId)).toEqual(["kept"]);
    expect(view.result.current.visits[0].works).toEqual([]);

    await act(() => jest.advanceTimersByTime(6000));
    expect(toast.result.current).toEqual([]);
    expect(view.result.current.works.map((row) => row.localId)).toEqual(["kept"]);
    expect(view.result.current.hiddenIds).toContain("removed");
    expect(view.result.current.visits).toHaveLength(1);
    expect(view.result.current.visits[0].works).toEqual([]);

    const secondView = await renderHook(useCollectionData);
    expect(secondView.result.current.works.map((row) => row.localId)).toEqual(["kept"]);

    mockReads.works.data = [{ ...work, deletedAt: Date.now() }, kept];
    await view.rerender({});
    expect(view.result.current.works.map((row) => row.localId)).toEqual(["kept"]);
    expect(view.result.current.loading).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});
