import { eq, sql } from "drizzle-orm";

import { db } from "@/db/client";
import { artworkEncounters, artworkPhotos, pendingScans, savedWorks, settings, visits } from "@/db/schema";
import { onCollectionChange } from "@/lib/account/sync-events";
import { parseSeenVisits, seenVisitsKey } from "@/lib/journal/visit-seen";

import type { Id } from "../../../convex/_generated/dataModel";
import { acknowledgeAlbum, linkArtworkVisit, pendingAlbum, selectArtworkEncounters } from "./artwork-album";
import { addArtworkPhoto } from "./artwork-album.testing";
import * as repo from "./visits";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
const venueId = "museum-1" as Id<"museums">;
const first = "00000000-0000-4000-8000-000000000001";
const second = "00000000-0000-4000-8000-000000000002";
const visit = {
  localId: first,
  venueId,
  venueName: "Museum",
  visitedOn: "2024-02-29",
  timeZone: "UTC",
};
beforeEach(async () => {
  await db.delete(savedWorks);
  await db.delete(visits);
});

it("uses the latest saved day for a museum move and clamps it to the destination's today", async () => {
  jest.useFakeTimers().setSystemTime(Date.parse("2024-02-29T10:00:00Z"));
  try {
    const museum = { venueId: "island" as Id<"museums">, venueName: "Island Museum", timeZone: "Pacific/Niue" };
    await repo.upsertVisit(visit);
    await repo.upsertVisit({ ...visit, localId: second });
    await repo.moveVisit(first, {
      venueId,
      venueName: visit.venueName,
      timeZone: visit.timeZone,
      visitedOn: "2024-02-20",
    });
    await repo.moveVisit(first, museum);
    await repo.moveVisit(second, museum);
    expect(await repo.getVisit(first)).toMatchObject({ ...museum, visitedOn: "2024-02-20" });
    expect(await repo.getVisit(second)).toMatchObject({ ...museum, visitedOn: "2024-02-28" });
  } finally {
    jest.useRealTimers();
  }
});

it("ends repeat visits at their latest capture, ignoring other visits and removed photos or encounters", async () => {
  const owner = "account:me";
  const noon = Date.parse("2024-02-29T12:00Z");
  await repo.upsertVisit({ ...visit, startedAt: noon }, owner);
  await repo.upsertVisit({ ...visit, localId: second, startedAt: noon }, owner);
  await db
    .insert(savedWorks)
    .values({ owner, localId: "repeat", title: "Painting", artist: "Artist", savedAt: noon - 86_400_000 });
  const photo = { savedLocalId: "repeat", path: "photo.jpg", kind: "full" as const, visitLocalId: first };
  addArtworkPhoto({ ...photo, localId: "current", capturedAt: noon + 7_200_000 }, owner);
  addArtworkPhoto({ ...photo, localId: "elsewhere", visitLocalId: second, capturedAt: noon + 10_800_000 }, owner);
  addArtworkPhoto({ ...photo, localId: "deleted", capturedAt: noon + 14_400_000, deletedAt: noon }, owner);
  expect(await repo.latestVisitSaveAt(first, owner)).toBe(noon + 7_200_000);
  expect(await repo.latestVisitSaveAt(first, "account:other")).toBeUndefined();
  await db.delete(artworkEncounters);
  expect(await repo.latestVisitSaveAt(first, owner)).toBeUndefined();
});

it("uses the original save time only for the visit where it was saved", async () => {
  const owner = "account:me";
  const noon = Date.parse("2024-02-29T12:00Z");
  await repo.upsertVisit(visit, owner);
  await repo.upsertVisit({ ...visit, localId: second }, owner);
  await db
    .insert(savedWorks)
    .values({ owner, localId: "no-photo", title: "Painting", artist: "Artist", savedAt: noon, visitLocalId: first });
  linkArtworkVisit("no-photo", first, owner);
  linkArtworkVisit("no-photo", second, owner);
  expect(await repo.latestVisitSaveAt(first, owner)).toBe(noon);
  expect(await repo.latestVisitSaveAt(second, owner)).toBeUndefined();
});

it("creates and links a visit atomically without copying photos, including retries", async () => {
  await db.insert(savedWorks).values({
    owner: "account:me",
    localId: "art",
    title: "Painting",
    artist: "Artist",
    savedAt: 1,
  });
  await repo.upsertVisit(visit, "account:me", "art");
  await repo.upsertVisit(visit, "account:me", "art");
  expect(await repo.listVisits("account:me")).toHaveLength(1);
  expect(await db.select().from(artworkEncounters)).toEqual([
    expect.objectContaining({
      owner: "account:me",
      savedLocalId: "art",
      visitLocalId: first,
    }),
  ]);
  expect(await db.select().from(artworkPhotos)).toEqual([]);
  await expect(repo.upsertVisit({ ...visit, localId: second }, "account:other", "art")).rejects.toThrow("not_found");
  expect(await repo.listVisits("account:other")).toEqual([]);
});

it("preserves empty, manual and repeat visits and retries the same UUID", async () => {
  await repo.upsertVisit(visit);
  await repo.upsertVisit(visit);
  await repo.upsertVisit({ ...visit, localId: second });
  expect((await repo.listVisits()).map((v) => v.localId)).toEqual([second, first]);
  expect(await repo.getVisit(first)).toMatchObject({
    startedAt: null,
    endedAt: null,
    revision: 0,
  });
});

it.each([
  { localId: "invalid" },
  { visitedOn: "2023-02-29" },
  { visitedOn: "2999-01-01" },
  { timeZone: "Unknown/City" },
  { reflection: "x".repeat(20_001) },
  { startedAt: 1 },
  { endedAt: 1 },
])("rejects invalid creates before persistence: %j", async (fields) => {
  await expect(repo.upsertVisit({ ...visit, ...fields })).rejects.toThrow("invalid_visit");
  expect(await repo.listVisits()).toEqual([]);
});

it("validates merged patches, allows reflection clearing and refuses foreign targets", async () => {
  await repo.upsertVisit({
    ...visit,
    reflection: "private",
    startedAt: Date.parse("2024-02-29T12:00Z"),
  });
  await expect(repo.patchVisit(first, { visitedOn: "2024-02-28" })).rejects.toThrow("invalid_visit");
  await expect(repo.patchVisit(first, { reflection: "" }, "account:other")).rejects.toThrow("not_found");
  await repo.patchVisit(first, { reflection: null });
  expect(await repo.getVisit(first)).toMatchObject({
    visitedOn: "2024-02-29",
    reflection: null,
  });
  await expect(repo.upsertVisit({ ...visit, venueId: "other" as never })).rejects.toThrow("invalid_visit");
});

it("keeps edits made during sync pending until their own revision is acknowledged", async () => {
  await repo.upsertVisit(visit);
  await repo.patchVisit(first, { reflection: "newer" });
  await repo.markVisitsSynced([
    {
      localId: first,
      revision: 0,
      visitId: "remote" as never,
      updatedAt: 10,
      updatedBy: "device" as never,
    },
  ]);
  expect(await repo.getVisit(first)).toMatchObject({
    reflection: "newer",
    syncedAt: null,
    remoteVisitId: "remote",
  });
});

it("leaves a sync: false patch pending without requesting a sync", async () => {
  const requests = jest.fn();
  const unsubscribe = onCollectionChange(requests);
  try {
    await repo.upsertVisit(visit);
    requests.mockClear();
    await repo.patchVisit(first, { reflection: "pause" }, undefined, {
      sync: false,
    });
    expect(await repo.getVisit(first)).toMatchObject({
      reflection: "pause",
      syncedAt: null,
    });
    expect(requests).not.toHaveBeenCalled();
    await repo.patchVisit(first, { reflection: "blur" });
    expect(requests).toHaveBeenCalledTimes(1);
  } finally {
    unsubscribe();
  }
});

it("accepts a remote visit the server stamped after this device crossed local midnight", async () => {
  jest.useFakeTimers().setSystemTime(Date.parse("2024-02-29T23:59:50Z"));
  try {
    await repo.upsertVisitsFromRemote([
      {
        visibility: "public" as const,
        _id: "remote" as never,
        _creationTime: 1,
        owner: { kind: "device", deviceId: "device" as never },
        localId: first,
        venueId,
        venueName: "Museum",
        visitedOn: "2024-03-01",
        timeZone: "UTC",
        updatedAt: Date.parse("2024-03-01T00:00:10Z"),
        updatedBy: "device" as never,
        changeVersion: 1,
      },
    ]);
    expect(await repo.getVisit(first)).toMatchObject({
      visitedOn: "2024-03-01",
      remoteVisitId: "remote",
    });
  } finally {
    jest.useRealTimers();
  }
});

it("writes nothing for a visit this phone already has, and still takes a changed one", async () => {
  const remote = {
    visibility: "public" as const,
    _id: "remote" as never,
    _creationTime: 1,
    owner: { kind: "device" as const, deviceId: "device" as never },
    localId: first,
    venueId,
    venueName: "Museum",
    visitedOn: "2024-02-29",
    timeZone: "UTC",
    updatedAt: 2,
    updatedBy: "device" as never,
    changeVersion: 1,
  };
  const writes = () => db.get<{ count: number }>(sql`select total_changes() as count`).count;
  await repo.upsertVisitsFromRemote([remote]);
  const before = writes();
  await repo.upsertVisitsFromRemote([remote]);
  expect(writes()).toBe(before);

  await repo.upsertVisitsFromRemote([{ ...remote, reflection: "Edited elsewhere", updatedAt: 3 }]);
  expect(await repo.getVisit(first)).toMatchObject({ reflection: "Edited elsewhere", syncedAt: 3 });
});

it("discards a visit for good, keeping its artworks and photos but not its notes or links", async () => {
  const owner = "account:me";
  await repo.upsertVisit({ ...visit, reflection: "Private words" }, owner);
  await db.insert(savedWorks).values({
    owner,
    localId: "kept",
    title: "Painting",
    artist: "Artist",
    savedAt: 1,
    visitLocalId: first,
    venueId,
  });
  addArtworkPhoto(
    { savedLocalId: "kept", localId: "photo", path: "photo.jpg", kind: "full", capturedAt: 1, visitLocalId: first },
    owner,
  );
  const requests = jest.fn();
  const unsubscribe = onCollectionChange(requests);
  try {
    repo.discardVisit(first, owner, 5);
    expect(requests).toHaveBeenCalled();
  } finally {
    unsubscribe();
  }
  expect(await repo.listVisits(owner)).toEqual([]);
  expect(await repo.getVisit(first, owner)).toBeUndefined();
  expect(await repo.findVisitOnDay(venueId, visit.visitedOn, owner)).toBeUndefined();
  expect(await repo.listUnsyncedVisits(owner)).toMatchObject([{ localId: first, deletedAt: 5, reflection: null }]);
  expect(await db.select().from(artworkEncounters)).toMatchObject([
    { savedLocalId: "kept", visitLocalId: first, deletedAt: 5, syncedAt: null },
  ]);
  expect(await db.select().from(savedWorks)).toMatchObject([{ localId: "kept", deletedAt: null }]);
  expect(await db.select().from(artworkPhotos)).toMatchObject([{ localId: "photo", deletedAt: null }]);
  const notFound = { data: { code: "not_found" } };
  await expect(repo.patchVisit(first, { reflection: "Edit" }, owner)).rejects.toMatchObject(notFound);
  await expect(repo.upsertVisit(visit, owner)).rejects.toMatchObject(notFound);
  expect(() => repo.discardVisit(first, owner)).toThrow("not_found");
  expect(() => linkArtworkVisit("kept", first, owner)).toThrow("Visit is unavailable");
});

it("applies a discard made on another device", async () => {
  await repo.upsertVisitsFromRemote([
    {
      visibility: "public" as const,
      _id: "remote" as never,
      _creationTime: 1,
      owner: { kind: "device", deviceId: "device" as never },
      localId: first,
      venueId,
      venueName: "Museum",
      visitedOn: visit.visitedOn,
      timeZone: "UTC",
      deletedAt: 5,
      updatedAt: 6,
      updatedBy: "device" as never,
      changeVersion: 1,
    },
  ]);
  expect(await repo.listVisits()).toEqual([]);
  expect(await repo.getVisit(first, undefined, { discarded: true })).toMatchObject({ deletedAt: 5, syncedAt: 6 });
});

it("unlinks artworks from a visit discarded on another device, including a link whose push is in flight", async () => {
  const owner = "account:me";
  const remote = {
    visibility: "public" as const,
    _id: "remote" as never,
    _creationTime: 1,
    owner: { kind: "device" as const, deviceId: "device" as never },
    localId: first,
    venueId,
    venueName: "Museum",
    visitedOn: visit.visitedOn,
    timeZone: "UTC",
    updatedAt: 2,
    updatedBy: "device" as never,
    changeVersion: 1,
  };
  await repo.upsertVisitsFromRemote([remote], owner);
  const work = { owner, title: "Painting", artist: "Artist", savedAt: 1, syncedAt: 1 };
  await db.insert(savedWorks).values([
    { ...work, localId: "synced-link" },
    { ...work, localId: "new-link" },
  ]);
  await db.insert(artworkEncounters).values([
    { owner, savedLocalId: "synced-link", visitLocalId: first, syncedAt: 3 },
    { owner, savedLocalId: "new-link", visitLocalId: first },
  ]);
  const inFlight = pendingAlbum(owner);
  await repo.upsertVisitsFromRemote([{ ...remote, deletedAt: 5, updatedAt: 6, changeVersion: 2 }], owner);
  // The server answers the in-flight live link with the discard's tombstone unchanged, so no later page repeats it.
  acknowledgeAlbum(inFlight, owner);
  expect(selectArtworkEncounters(owner).all()).toEqual([]);
  expect(await db.select().from(artworkEncounters)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ savedLocalId: "synced-link", deletedAt: 5, syncedAt: 3 }),
      expect.objectContaining({ savedLocalId: "new-link", deletedAt: 5, syncedAt: expect.any(Number) }),
    ]),
  );
  expect(pendingAlbum(owner).encounters).toEqual([]);
});

it("defaults new visits to Public and preserves an explicit Private choice across later saves", async () => {
  await repo.upsertVisit(visit);
  expect(await repo.getVisit(first)).toMatchObject({ visibility: "public" });
  await repo.patchVisit(first, { visibility: "private" });
  await repo.upsertVisit({ ...visit, reflection: "A later note" });
  expect(await repo.getVisit(first)).toMatchObject({
    visibility: "private",
    reflection: "A later note",
  });
  await repo.upsertVisit({ ...visit, localId: second });
  expect(await repo.getVisit(second)).toMatchObject({ visibility: "public" });
});

it("finds the visit at a museum on a day, latest started first, and only open ones on request", async () => {
  const noon = Date.parse("2024-02-29T12:00Z");
  await repo.upsertVisit({ ...visit, startedAt: noon, endedAt: noon + 1 });
  await repo.upsertVisit({ ...visit, localId: second, startedAt: noon + 2 });
  await repo.upsertVisit({
    ...visit,
    localId: "00000000-0000-4000-8000-000000000003",
    visitedOn: "2024-02-28",
  });
  await repo.upsertVisit({
    ...visit,
    localId: "00000000-0000-4000-8000-000000000004",
    venueId: "museum-2" as Id<"museums">,
  });
  expect((await repo.findVisitOnDay(venueId, "2024-02-29"))?.localId).toBe(second);
  await repo.patchVisit(second, { endedAt: noon + 3 });
  expect(await repo.findVisitOnDay(venueId, "2024-02-29", undefined, { open: true })).toBeUndefined();
  expect(await repo.findVisitOnDay(venueId, "2024-02-29", "account:other")).toBeUndefined();
  expect(await repo.findVisitOnDay(venueId, "2024-03-01")).toBeUndefined();
});

it("lists the visits still open, never one logged by hand without times, ended, discarded or another owner's", async () => {
  const owner = "account:me";
  const noon = Date.parse("2024-02-29T12:00Z");
  const [ended, discarded, theirs] = [3, 4, 5].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
  await repo.upsertVisit({ ...visit, startedAt: noon }, owner);
  await repo.upsertVisit({ ...visit, localId: second }, owner);
  await repo.upsertVisit({ ...visit, localId: ended, startedAt: noon, endedAt: noon + 1 }, owner);
  await repo.upsertVisit({ ...visit, localId: discarded, startedAt: noon }, owner);
  repo.discardVisit(discarded, owner);
  await repo.upsertVisit({ ...visit, localId: theirs, startedAt: noon }, "account:other");
  expect(await repo.listOpenVisits(owner)).toEqual([expect.objectContaining({ localId: first, startedAt: noon })]);
});

it("counts a visit the server sends already ended as seen, so only one that ends on this device is new", async () => {
  const owner = "account:seen";
  const noon = Date.parse("2024-02-29T12:00Z");
  const [arrivedEnded, endedElsewhere, endsHere] = [3, 4, 5].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
  const remote = {
    visibility: "public" as const,
    _id: "remote" as never,
    _creationTime: 1,
    owner: { kind: "device" as const, deviceId: "device" as never },
    venueId,
    venueName: "Museum",
    visitedOn: visit.visitedOn,
    timeZone: "UTC",
    startedAt: noon,
    updatedAt: noon + 10,
    updatedBy: "device" as never,
    changeVersion: 1,
  };
  const seen = async () =>
    new Set(
      parseSeenVisits(
        (
          await db
            .select()
            .from(settings)
            .where(eq(settings.key, seenVisitsKey(owner)))
        )[0]?.value,
      ),
    );
  await repo.upsertVisitsFromRemote(
    [
      { ...remote, localId: arrivedEnded, endedAt: noon + 5 },
      { ...remote, localId: endedElsewhere },
      { ...remote, localId: endsHere },
    ],
    owner,
  );
  expect(await seen()).toEqual(new Set([arrivedEnded]));

  await repo.patchVisit(endsHere, { endedAt: noon + 7 }, owner);
  const { revision } = (await repo.getVisit(endsHere, owner))!;
  await repo.markVisitsSynced(
    [{ localId: endsHere, visitId: "remote" as never, revision, updatedAt: noon + 20, updatedBy: "device" as never }],
    owner,
  );
  await repo.upsertVisitsFromRemote(
    [
      { ...remote, localId: endedElsewhere, endedAt: noon + 6, updatedAt: noon + 30 },
      { ...remote, localId: endsHere, endedAt: noon + 7, updatedAt: noon + 30 },
    ],
    owner,
  );
  expect(await seen()).toEqual(new Set([arrivedEnded, endedElsewhere]));
});

it("moves a visit to another museum and day with its saves and unsent scans, keeping its clock times", async () => {
  const noon = Date.parse("2024-02-29T12:00Z");
  const otherVenue = "museum-2" as Id<"museums">;
  await repo.upsertVisit({ ...visit, startedAt: noon, endedAt: noon + 3_600_000 }, "account:me");
  await repo.upsertVisit({ ...visit, localId: second }, "account:me");
  const work = { title: "Painting", artist: "Artist", savedAt: noon, venueId, venueName: "Museum", syncedAt: 10 };
  await db.insert(savedWorks).values([
    { ...work, owner: "account:me", localId: "moves", visitLocalId: first },
    { ...work, owner: "account:me", localId: "stays", visitLocalId: second },
  ]);
  const scan = {
    owner: "account:me",
    photoPath: "photo.jpg",
    cropPath: "crop.jpg",
    vector: [0.5],
    descriptors: new Uint8Array([1]).buffer,
    keypoints: new Uint8Array([2]).buffer,
    modelVersion: "model-v1",
    attemptModelVersion: "model-v1",
    capturedAt: noon,
    createdAt: noon,
    venueId,
    visitLocalId: first,
  };
  await db.insert(pendingScans).values([
    { ...scan, localId: "unsent" },
    { ...scan, localId: "sent", scanId: "scan" as Id<"scans"> },
  ]);
  await repo.moveVisit(
    first,
    { venueId: otherVenue, venueName: "Other Museum", visitedOn: "2024-02-27", timeZone: "Asia/Tokyo" },
    "account:me",
  );
  expect(await repo.getVisit(first, "account:me")).toMatchObject({
    venueId: otherVenue,
    venueName: "Other Museum",
    visitedOn: "2024-02-27",
    timeZone: "Asia/Tokyo",
    startedAt: Date.parse("2024-02-27T12:00+09:00"),
    endedAt: Date.parse("2024-02-27T13:00+09:00"),
    revision: 1,
  });
  const works = await db.select().from(savedWorks);
  expect(works.find((row) => row.localId === "moves")).toMatchObject({
    venueId: otherVenue,
    venueName: "Other Museum",
    syncedAt: 10,
  });
  expect(works.find((row) => row.localId === "stays")).toMatchObject({ venueId, venueName: "Museum" });
  const scans = await db.select().from(pendingScans);
  expect(scans.find((row) => row.localId === "unsent")?.venueId).toBe(otherVenue);
  expect(scans.find((row) => row.localId === "sent")?.venueId).toBe(venueId);
  await db.delete(pendingScans);
});

it("refuses to move a visit to a future day or a missing visit", async () => {
  await repo.upsertVisit(visit);
  const to = { venueId, venueName: "Museum", visitedOn: "2999-01-01", timeZone: "UTC" };
  await expect(repo.moveVisit(first, to)).rejects.toThrow("invalid_visit");
  await expect(repo.moveVisit(second, { ...to, visitedOn: "2024-02-28" })).rejects.toThrow("not_found");
  expect(await repo.getVisit(first)).toMatchObject({ visitedOn: "2024-02-29", revision: 0 });
});
