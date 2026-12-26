import { eq } from "drizzle-orm";

import { db } from "@/db/client";
import { artworkPhotos, savedWorks, visits } from "@/db/schema";

import type { Id } from "../../../convex/_generated/dataModel";
import {
  acknowledgeAlbum,
  albumMediaPending,
  albumPhotoTransfers,
  applyAlbum,
  publishablePhotoSelections,
  publishableWallItems,
  saveArtworkSession,
  editArtworkPhoto,
  linkArtworkVisit,
  linkArtworkVisits,
  linkArtworksVisit,
  pendingAlbum,
  selectAllArtworkPhotos,
  selectArtworkEncounters,
  selectArtworkPhotos,
  selectVisitArtworkPhotos,
  unlinkArtworkVisit,
} from "./artwork-album";
import { addArtworkPhoto } from "./artwork-album.testing";
import { listMissingAlbumPhotos } from "./missing-pictures";
import {
  insertSavedWork,
  replaceSavedCrop,
  softDeleteSavedWork,
  selectSavedWork,
  updatePhotoTransfer,
} from "./saved-works";
import { discardVisit, getVisit, upsertVisit } from "./visits";

jest.mock("@/db/client");
const mockFiles = new Set<string>();
jest.mock("expo-file-system", () =>
  jest.requireActual("@/lib/files/file-system-mock").mockFileSystem((uri: string) => mockFiles.has(uri)),
);
const owner = "device:test-installation";
beforeAll(async () => {
  await upsertVisit({
    localId: "ab7f8f54-0af5-4ac0-8839-bc5fc00e3341",
    venueId: "museum" as never,
    venueName: "Museum",
    visitedOn: "2026-09-01",
    timeZone: "UTC",
  });
  await upsertVisit({
    localId: "ab7f8f54-0af5-4ac0-8839-bc5fc00e3342",
    venueId: "museum" as never,
    venueName: "Museum",
    visitedOn: "2026-09-02",
    timeZone: "UTC",
  });
  await insertSavedWork({
    localId: "work",
    title: "Lilies",
    artist: "Monet",
    savedAt: 1,
    photoPath: "full.jpg",
    visitLocalId: "ab7f8f54-0af5-4ac0-8839-bc5fc00e3341",
    venueId: "museum" as never,
  });
});

it("keeps photo kinds together and links a repeat visit only once", () => {
  addArtworkPhoto({
    localId: "detail",
    savedLocalId: "work",
    path: "detail.jpg",
    capturedAt: 2,
    kind: "detail",
    visitLocalId: "ab7f8f54-0af5-4ac0-8839-bc5fc00e3342",
  });
  addArtworkPhoto({
    localId: "label",
    savedLocalId: "work",
    path: "label.jpg",
    capturedAt: 3,
    kind: "label",
    visitLocalId: "ab7f8f54-0af5-4ac0-8839-bc5fc00e3342",
  });
  linkArtworkVisit("work", "ab7f8f54-0af5-4ac0-8839-bc5fc00e3342");
  expect(
    selectArtworkPhotos("work")
      .all()
      .map((row) => row.kind),
  ).toEqual(["full", "detail", "label"]);
  expect(selectArtworkEncounters().all()).toHaveLength(2);
});

it("scopes photos to the visit they were taken on, so a repeat visit does not inherit earlier photos", () => {
  expect(
    selectVisitArtworkPhotos("work", "ab7f8f54-0af5-4ac0-8839-bc5fc00e3341")
      .all()
      .map((row) => row.kind),
  ).toEqual(["full"]);
  expect(
    selectVisitArtworkPhotos("work", "ab7f8f54-0af5-4ac0-8839-bc5fc00e3342")
      .all()
      .map((row) => row.kind),
  ).toEqual(["detail", "label"]);
  expect(selectVisitArtworkPhotos("work", "ab7f8f54-0af5-4ac0-8839-bc5fc00e3342", "account:other").all()).toEqual([]);
});

it("lists all photos in the order they were taken, even when an older one is added later", async () => {
  const importer = "account:importer";
  const work = { localId: "scanned", title: "Lilies", artist: "Monet", savedAt: 2, photoPath: "scan.jpg" };
  await insertSavedWork(work, importer);
  addArtworkPhoto(
    { localId: "library", savedLocalId: "scanned", path: "library.jpg", capturedAt: 1, kind: "full" },
    importer,
  );
  expect(
    selectAllArtworkPhotos(importer)
      .all()
      .map((row) => row.path),
  ).toEqual(["library.jpg", "scan.jpg"]);
});

it("rejects foreign artwork and visit identifiers", async () => {
  await insertSavedWork({ localId: "foreign", title: "Private", artist: "", savedAt: 1 }, "account:other");
  expect(() => linkArtworkVisit("foreign", "ab7f8f54-0af5-4ac0-8839-bc5fc00e3341")).toThrow("Artwork is unavailable");
  expect(() => linkArtworkVisit("work", "foreign")).toThrow("Visit is unavailable");
  expect(selectArtworkPhotos("work", "account:other").all()).toEqual([]);
});

it("unlinking preserves photographs and the visit record", async () => {
  unlinkArtworkVisit("work", "ab7f8f54-0af5-4ac0-8839-bc5fc00e3342");
  expect(selectArtworkEncounters().all()).toHaveLength(1);
  expect(selectArtworkPhotos("work").all()).toHaveLength(3);
  expect(await getVisit("ab7f8f54-0af5-4ac0-8839-bc5fc00e3342")).toMatchObject({
    localId: "ab7f8f54-0af5-4ac0-8839-bc5fc00e3342",
  });
  linkArtworkVisit("work", "ab7f8f54-0af5-4ac0-8839-bc5fc00e3342");
  expect(
    selectArtworkEncounters()
      .all()
      .find((row) => row.visitLocalId === "ab7f8f54-0af5-4ac0-8839-bc5fc00e3342")?.deletedAt,
  ).toBeNull();
});

it("deleting the artwork tombstones its album and retains visits", async () => {
  await softDeleteSavedWork("work", 20);
  expect(selectArtworkPhotos("work").all()).toEqual([]);
  expect(selectArtworkEncounters().all()).toEqual([]);
  const album = db.select().from(artworkPhotos).where(eq(artworkPhotos.savedLocalId, "work")).all();
  expect(album.length).toBeGreaterThan(0);
  expect(album.every((row) => row.deletedAt === 20 && row.syncedAt === null)).toBe(true);
  expect(await getVisit("ab7f8f54-0af5-4ac0-8839-bc5fc00e3341")).toMatchObject({
    localId: "ab7f8f54-0af5-4ac0-8839-bc5fc00e3341",
  });
});

it("rolls back a whole capture session when a photo belongs to another artwork", () => {
  expect(() =>
    saveArtworkSession(
      "new",
      { localId: "new", title: "New work", artist: "", savedAt: 30 },
      [
        {
          localId: "new-photo",
          savedLocalId: "new",
          path: "new.jpg",
          kind: "full",
          capturedAt: 30,
        },
        {
          localId: "detail",
          savedLocalId: "new",
          path: "detail.jpg",
          kind: "detail",
          capturedAt: 31,
        },
      ],
      undefined,
      owner,
    ),
  ).toThrow("Photo belongs to another artwork");
  expect(selectSavedWork("new").get()).toBeUndefined();
  expect(selectArtworkPhotos("new").all()).toEqual([]);
});

it("links a new saved crop to its capture photo even when their local IDs differ", () => {
  saveArtworkSession(
    "new-crop-work",
    {
      localId: "new-crop-work",
      title: "Painting",
      artist: "",
      savedAt: 1,
      photoPath: "capture.jpg",
      cropPath: "crop.jpg",
    },
    [{ localId: "capture-photo", savedLocalId: "new-crop-work", path: "capture.jpg", kind: "full", capturedAt: 1 }],
    undefined,
    owner,
  );
  expect(selectSavedWork("new-crop-work").get()).toMatchObject({ cropPhotoLocalId: "capture-photo" });
});

it("moves photos and their visit link atomically and reuses deleted capacity", async () => {
  const visitLocalId = "ab7f8f54-0af5-4ac0-8839-bc5fc00e3341";
  await insertSavedWork({
    localId: "move-source",
    title: "Source",
    artist: "",
    savedAt: 1,
    photoPath: "source.jpg",
    visitLocalId,
    venueId: "museum" as never,
  });
  await insertSavedWork({
    localId: "move-target",
    title: "Target",
    artist: "",
    savedAt: 1,
  });
  for (let i = 0; i < 100; i++) {
    addArtworkPhoto({
      localId: `capacity-${i}`,
      savedLocalId: "move-target",
      path: "photo.jpg",
      capturedAt: i,
      kind: "full",
    });
  }
  expect(() => editArtworkPhoto("move-source", { savedLocalId: "move-target" })).toThrow("100 photos");
  expect(
    selectArtworkEncounters()
      .all()
      .filter((row) => row.savedLocalId === "move-target"),
  ).toHaveLength(0);
  editArtworkPhoto("capacity-0", { deletedAt: 20 });
  editArtworkPhoto("move-source", { savedLocalId: "move-target" });
  expect(selectArtworkPhotos("move-target").all()).toHaveLength(100);
  expect(
    selectArtworkEncounters()
      .all()
      .find((row) => row.savedLocalId === "move-target"),
  ).toMatchObject({ visitLocalId });
});

it("moves a retained photo without linking its discarded visit to the destination artwork", async () => {
  const visitLocalId = "ab7f8f54-0af5-4ac0-8839-bc5fc00e3343";
  await upsertVisit({
    localId: visitLocalId,
    venueId: "museum" as never,
    venueName: "Museum",
    visitedOn: "2026-09-01",
    timeZone: "UTC",
  });
  await insertSavedWork({
    localId: "discarded-source",
    title: "Source",
    artist: "",
    savedAt: 1,
    photoPath: "retained.jpg",
    visitLocalId,
    venueId: "museum" as never,
  });
  await insertSavedWork({ localId: "discarded-target", title: "Target", artist: "", savedAt: 1 });
  discardVisit(visitLocalId);
  editArtworkPhoto("discarded-source", { savedLocalId: "discarded-target", kind: "detail", caption: "Retained" });
  expect(selectArtworkPhotos("discarded-source").all()).toEqual([]);
  expect(selectArtworkPhotos("discarded-target").all()).toMatchObject([
    { path: "retained.jpg", kind: "detail", caption: "Retained", visitLocalId, deletedAt: null, syncedAt: null },
  ]);
  expect(
    selectArtworkEncounters()
      .all()
      .filter((row) => row.savedLocalId === "discarded-target"),
  ).toEqual([]);
});

it("reports media a publish depends on as pending until its rows and bytes reach the server", async () => {
  mockFiles.add("file:///documents/pending.jpg");
  await insertSavedWork({
    localId: "pending-work",
    title: "Pending",
    artist: "",
    savedAt: 1,
    photoPath: "pending.jpg",
  });
  expect(albumMediaPending(owner, {})).toBe(false);
  expect(albumMediaPending(owner, { photoLocalIds: ["pending-work"] })).toBe(true);
  expect(albumMediaPending(owner, { saveLocalIds: ["pending-work"] })).toBe(true);
  db.update(artworkPhotos).set({ syncedAt: 5 }).where(eq(artworkPhotos.localId, "pending-work")).run();
  expect(albumMediaPending(owner, { saveLocalIds: ["pending-work"] })).toBe(false);
  expect(albumMediaPending(owner, { photoLocalIds: ["pending-work"] })).toBe(true);
  db.update(artworkPhotos)
    .set({ storageId: "stored" as never })
    .where(eq(artworkPhotos.localId, "pending-work"))
    .run();
  expect(
    albumMediaPending(owner, {
      photoLocalIds: ["pending-work"],
      saveLocalIds: ["pending-work"],
    }),
  ).toBe(false);
});

it("waits for a replacement crop only when the post uses it and its file can upload", async () => {
  const localId = "recropped";
  await insertSavedWork({
    localId,
    title: "Lilies",
    artist: "",
    savedAt: 1,
    syncedAt: 2,
    photoPath: "full.jpg",
    cropStorageId: "previous",
  });
  db.update(artworkPhotos).set({ syncedAt: 2, storageId: "original" }).where(eq(artworkPhotos.localId, localId)).run();
  const original = { photoLocalIds: [localId], saveLocalIds: [localId] };
  const framed = { ...original, cropSaveLocalIds: [localId] };
  replaceSavedCrop(localId, "edit.jpg", null, "full.jpg", owner);
  expect(albumMediaPending(owner, framed)).toBe(false);
  mockFiles.add("file:///documents/edit.jpg");
  expect(albumMediaPending(owner, original)).toBe(false);
  expect(albumMediaPending(owner, framed)).toBe(true);
  await updatePhotoTransfer(localId, { cropStorageId: "new" }, owner);
  expect(albumMediaPending(owner, framed)).toBe(false);
});

it("links a selection atomically and rolls every new link back if one artwork is unavailable", async () => {
  await insertSavedWork({
    localId: "batch-one",
    title: "One",
    artist: "",
    savedAt: 1,
  });
  await insertSavedWork({
    localId: "batch-two",
    title: "Two",
    artist: "",
    savedAt: 1,
  });
  const visitId = "ab7f8f54-0af5-4ac0-8839-bc5fc00e3341";
  expect(() => linkArtworksVisit(["batch-one", "missing"], visitId)).toThrow("Artwork is unavailable");
  expect(
    selectArtworkEncounters()
      .all()
      .filter((row) => row.savedLocalId === "batch-one"),
  ).toEqual([]);
  linkArtworksVisit(["batch-one", "batch-two", "batch-one"], visitId);
  expect(
    selectArtworkEncounters()
      .all()
      .filter((row) => row.savedLocalId.startsWith("batch-")),
  ).toHaveLength(2);
});

it("links one artwork to several visits atomically", async () => {
  await insertSavedWork({
    localId: "multi-visit",
    title: "Multi",
    artist: "",
    savedAt: 1,
  });
  const first = "ab7f8f54-0af5-4ac0-8839-bc5fc00e3341";
  const second = "ab7f8f54-0af5-4ac0-8839-bc5fc00e3342";
  expect(() => linkArtworkVisits("multi-visit", [first, "missing-visit"])).toThrow("Visit is unavailable");
  expect(
    selectArtworkEncounters()
      .all()
      .filter((row) => row.savedLocalId === "multi-visit"),
  ).toEqual([]);
  linkArtworkVisits("multi-visit", [first, second, first]);
  expect(
    selectArtworkEncounters()
      .all()
      .filter((row) => row.savedLocalId === "multi-visit")
      .map((row) => row.visitLocalId)
      .sort(),
  ).toEqual([first, second]);
});

it("pushes album rows only once the server has their save and visit", async () => {
  const visitId = "ab7f8f54-0af5-4ac0-8839-bc5fc00e3344";
  await upsertVisit({
    localId: visitId,
    venueId: "museum" as never,
    venueName: "Museum",
    visitedOn: "2026-09-03",
    timeZone: "UTC",
  });
  await insertSavedWork({
    localId: "waiting-work",
    title: "Waiting",
    artist: "",
    savedAt: 1,
    photoPath: "waiting.jpg",
  });
  linkArtworkVisit("waiting-work", visitId);
  addArtworkPhoto({
    localId: "waiting-detail",
    savedLocalId: "waiting-work",
    path: "detail.jpg",
    capturedAt: 2,
    kind: "detail",
    visitLocalId: visitId,
  });
  const pushed = () => {
    const { photos, encounters } = pendingAlbum(owner);
    return {
      photos: photos.filter((row) => row.savedLocalId === "waiting-work").map((row) => row.localId),
      encounters: encounters.filter((row) => row.savedLocalId === "waiting-work").length,
    };
  };
  const accepted = { syncedAt: 5, syncedBy: "device" as Id<"devices"> };
  expect(pushed()).toEqual({ photos: [], encounters: 0 });
  db.update(savedWorks).set(accepted).where(eq(savedWorks.localId, "waiting-work")).run();
  expect(pushed()).toEqual({ photos: ["waiting-work"], encounters: 0 });
  db.update(visits).set(accepted).where(eq(visits.localId, visitId)).run();
  expect(pushed()).toEqual({ photos: ["waiting-work", "waiting-detail"], encounters: 1 });
  // An edit waiting on either parent's journal sync leaves the server's copy in place.
  db.update(savedWorks).set({ syncedAt: null }).where(eq(savedWorks.localId, "waiting-work")).run();
  db.update(visits).set({ syncedAt: null }).where(eq(visits.localId, visitId)).run();
  expect(pushed()).toEqual({ photos: ["waiting-work", "waiting-detail"], encounters: 1 });
});

it("leaves photos that can never transfer out of the publish gate and payloads, but keeps them in the album", async () => {
  await insertSavedWork({ localId: "lost-work", title: "Lost", artist: "", savedAt: 1, syncedAt: 2 });
  db.update(savedWorks).set({ cropStorageId: "crop-backup" }).where(eq(savedWorks.localId, "lost-work")).run();
  const photo = { owner, savedLocalId: "lost-work", kind: "full" as const, capturedAt: 1, syncedAt: 3 };
  db.insert(artworkPhotos)
    .values([
      { ...photo, localId: "lost", path: "lost.jpg" },
      { ...photo, localId: "unmatched-backup", recoveryStorageId: "old-backup" },
      { ...photo, localId: "crop-restorable", recoveryStorageId: "crop-backup" },
      { ...photo, localId: "on-disk", path: "on-disk.jpg" },
      { ...photo, localId: "stored", storageId: "stored-file" },
    ])
    .run();
  mockFiles.add("file:///documents/on-disk.jpg");
  // Another phone pushed this row; its bytes arrive once that phone uploads them.
  applyAlbum(
    [
      {
        _id: "from-other-phone" as Id<"artworkPhotos">,
        _creationTime: 1,
        owner: { kind: "device", deviceId: "other-phone" as Id<"devices"> },
        localId: "from-other-phone",
        savedLocalId: "lost-work",
        saveId: "saved" as Id<"collections">,
        kind: "detail",
        capturedAt: 1,
        updatedAt: 3,
        changeVersion: 1,
      },
    ],
    [],
    owner,
  );

  for (const id of ["lost", "unmatched-backup", "stored"]) {
    expect(albumMediaPending(owner, { photoLocalIds: [id] })).toBe(false);
  }
  for (const id of ["crop-restorable", "on-disk", "from-other-phone"]) {
    expect(albumMediaPending(owner, { photoLocalIds: [id] })).toBe(true);
  }
  expect(
    albumPhotoTransfers(owner)
      .filter((row) => row.savedLocalId === "lost-work")
      .map((row) => row.localId),
  ).toEqual(["crop-restorable", "on-disk"]);
  expect(listMissingAlbumPhotos(owner, [], 10).map((row) => row.localId)).toEqual(["stored"]);
  expect(
    publishablePhotoSelections(owner, [
      { saveLocalId: "lost-work", photoLocalIds: ["lost", "stored", "from-other-phone"] },
      { saveLocalId: "other-work", photoLocalIds: ["unmatched-backup"] },
    ]),
  ).toEqual([{ saveLocalId: "lost-work", photoLocalIds: ["stored", "from-other-phone"] }]);
  expect(
    publishableWallItems(owner, [
      { placementId: "a", photoLocalId: "lost" },
      { placementId: "b", photoLocalId: "stored" },
      { placementId: "c" },
      { placementId: "d", photoLocalId: "from-other-phone" },
    ]),
  ).toEqual([
    { placementId: "a", photoLocalId: undefined },
    { placementId: "b", photoLocalId: "stored" },
    { placementId: "c" },
    { placementId: "d", photoLocalId: "from-other-phone" },
  ]);
  expect(
    selectArtworkPhotos("lost-work")
      .all()
      .map((row) => row.localId),
  ).toEqual(expect.arrayContaining(["lost", "unmatched-backup"]));

  const lostWork = eq(savedWorks.localId, "lost-work");
  db.update(savedWorks)
    .set({ syncedAt: null, syncedBy: "device" as Id<"devices"> })
    .where(lostWork)
    .run();
  expect(albumPhotoTransfers(owner).filter((row) => row.savedLocalId === "lost-work")).toHaveLength(2);
  expect(listMissingAlbumPhotos(owner, [], 10)).toHaveLength(1);
  db.update(savedWorks).set({ syncedBy: null }).where(lostWork).run();
  expect(albumPhotoTransfers(owner).filter((row) => row.savedLocalId === "lost-work")).toEqual([]);
  expect(listMissingAlbumPhotos(owner, [], 10)).toEqual([]);
});

it("pushes only the asked owner's photos and visit links, also when two owners hold the same ids", async () => {
  const venue = { venueId: "museum" as never, venueName: "Museum" };
  const visitLocalId = "ab7f8f54-0af5-4ac0-8839-bc5fc00e3345";
  const [reader, other] = ["account:reader", "account:other"];
  for (const account of [reader, other]) {
    await upsertVisit({ ...venue, localId: visitLocalId, visitedOn: "2026-09-04", timeZone: "UTC" }, account);
    await insertSavedWork(
      {
        ...venue,
        localId: "shared",
        title: "Shared",
        artist: "",
        savedAt: 1,
        photoPath: `${account}.jpg`,
        visitLocalId,
      },
      account,
    );
  }
  const accepted = { syncedAt: 5, syncedBy: "device" as Id<"devices"> };
  db.update(savedWorks).set(accepted).where(eq(savedWorks.localId, "shared")).run();
  db.update(visits).set(accepted).where(eq(visits.localId, visitLocalId)).run();
  for (const account of [reader, other]) {
    expect(pendingAlbum(account)).toEqual({
      photos: [expect.objectContaining({ owner: account, path: `${account}.jpg` })],
      encounters: [expect.objectContaining({ owner: account, savedLocalId: "shared" })],
    });
  }
  acknowledgeAlbum(pendingAlbum(reader), reader);
  expect(pendingAlbum(reader)).toEqual({ photos: [], encounters: [] });
  expect(pendingAlbum(other)).toMatchObject({ photos: [{ owner: other }], encounters: [{ owner: other }] });
});
