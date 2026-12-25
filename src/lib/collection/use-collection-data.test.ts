import { act, renderHook } from "@testing-library/react-native";

import type { SavedWork } from "@/db/schema";

import { scheduleRemoval, usePendingRemovals } from "./pending-removals";
import { useCollectionData } from "./use-collection-data";

const mockReads: Record<string, { data: unknown[]; updatedAt?: Date; error?: Error }> = {};
jest.mock("@/db/use-live-query", () => ({
  useLiveQuery: (query: string) => mockReads[query],
}));
jest.mock("@/db/repos/artwork-album", () => ({
  selectArtworkEncounters: () => "encounters",
  selectAllArtworkPhotos: () => "photos",
}));
jest.mock("@/db/repos/saved-works", () => ({
  listSavedWorks: () => "works",
  listDeletedSaveIds: () => "deleted",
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
  for (const key of ["encounters", "photos", "works", "deleted", "visits"]) {
    mockReads[key] = { data: [], updatedAt: new Date() };
  }
});

it.each(["encounters", "photos", "deleted"])("keeps collection counts pending until %s finish loading", async (key) => {
  mockReads[key].updatedAt = undefined;
  const view = await renderHook(useCollectionData);
  expect(view.result.current.loading).toBe(true);
  mockReads[key].updatedAt = new Date();
  await view.rerender({});
  expect(view.result.current.loading).toBe(false);
});

it.each(["encounters", "photos", "deleted"])("ends loading and surfaces a failed %s read", async (key) => {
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

it("does work in step with the size of the collection", async () => {
  async function rowReads(size: number) {
    const reads = jest.fn(Reflect.get);
    const rows = (row: (index: number) => object) =>
      Array.from(
        { length: size },
        (_, index) => new Proxy({ owner: "account:a", deletedAt: null, ...row(index) }, { get: reads }),
      );
    mockReads.works.data = rows((index) => ({ localId: `save-${index}` }));
    mockReads.photos.data = rows((index) => ({ savedLocalId: `save-${index}` }));
    mockReads.encounters.data = rows((index) => ({ savedLocalId: `save-${index}`, visitLocalId: `visit-${index}` }));
    mockReads.visits.data = rows((index) => ({
      localId: `visit-${index}`,
      venueId: "museum",
      visitedOn: "2026-09-22",
    }));
    await renderHook(useCollectionData);
    return reads.mock.calls.length;
  }
  // Four times the artworks is about four times the reads; matching every artwork with every row would be sixteen.
  expect(await rowReads(400)).toBeLessThan(6 * (await rowReads(100)));
});

it("hides saves deleted on another device", async () => {
  mockReads.deleted.data = [
    { owner: "account:a", localId: "gone" },
    { owner: "account:b", localId: "not-mine" },
  ];
  const { result } = await renderHook(useCollectionData);
  expect(result.current.hiddenIds).toEqual(["gone"]);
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

    mockReads.works.data = [kept];
    mockReads.deleted.data = [{ owner: work.owner, localId: work.localId }];
    await view.rerender({});
    expect(view.result.current.works.map((row) => row.localId)).toEqual(["kept"]);
    expect(view.result.current.hiddenIds).toEqual(["removed"]);
    expect(view.result.current.loading).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});
