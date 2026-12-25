import { eq } from "drizzle-orm";

import { db } from "@/db/client";
import { artworkPhotos, pendingScans, savedWorks } from "@/db/schema";
import { syncArtworkAlbums } from "@/lib/account/album-sync";
import { syncCollectionPhotos } from "@/lib/account/photo-sync";

import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { saveArtworkSession } from "./artwork-album";
import { enqueuePendingScan, getPendingScan, pendingScansQuery } from "./pending-scans";
import { pendingSavedRecognition } from "./saved-recognition";
import * as repository from "./saved-works";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("expo-file-system", () => ({
  Paths: { document: "file:///documents" },
  File: class {
    exists = true;
  },
}));
const mockRemove = jest.fn();
jest.mock("@/lib/account/photo-transfer", () => ({
  removePhotoFile: (path: string) => mockRemove(path),
  uploadCollectionPhoto: jest.fn(),
  downloadCollectionPhoto: jest.fn(),
}));
const mockMutation = jest.fn();
jest.mock("@/lib/convex-client", () => ({
  convex: { mutation: (...args: unknown[]) => mockMutation(...args) },
}));
const emptyAlbumPage = { photos: [], encounters: [], saves: [], visits: [], checkpoint: 0, hasMore: false };

const owner = "device:test-installation";
const context = { owner, scope: "device:scope", accountId: null, deviceId: "device" as Id<"devices"> };

beforeEach(() => {
  db.delete(artworkPhotos).run();
  db.delete(savedWorks).run();
  db.delete(pendingScans).run();
  mockRemove.mockReset();
  mockMutation.mockReset().mockResolvedValue(emptyAlbumPage);
});

async function savedCapture(photoId = "capture") {
  await enqueuePendingScan({
    localId: "capture",
    savedPhotoLocalId: photoId === "capture" ? null : photoId,
    photoPath: "photos/original.jpg",
    cropPath: "crops/model.jpg",
    labelPhotoPath: "labels/label.jpg",
    vector: [1],
    descriptors: new ArrayBuffer(0),
    keypoints: new ArrayBuffer(0),
    modelVersion: "model",
    attemptModelVersion: "model",
    capturedAt: 1,
    createdAt: 1,
  });
  saveArtworkSession(
    "work",
    {
      localId: "work",
      title: "Water Lilies",
      artist: "Monet",
      savedAt: 1,
      photoPath: "photos/original.jpg",
      cropPath: "crops/model.preview.jpg",
    },
    [{ localId: photoId, savedLocalId: "work", kind: "full", capturedAt: 1, path: "photos/original.jpg" }],
    undefined,
    owner,
  );
}

it.each(["capture", "legacy-photo"])(
  "removes a deleted original linked to its saved capture by %s",
  async (photoId) => {
    await savedCapture(photoId);
    await repository.softDeleteSavedWork("work", 2, owner);
    expect(pendingScansQuery(owner).all()).toEqual([]);
    const removeFile = jest.fn();

    await syncCollectionPhotos({
      ...repository,
      upload: jest.fn(),
      download: jest.fn(),
      removeFile,
    });

    expect(removeFile).toHaveBeenCalledWith("photos/original.jpg");
    expect(removeFile).toHaveBeenCalledWith("crops/model.preview.jpg");
  },
);

it.each(["capture", "legacy-photo"])(
  "removes all source files before retiring a deleted capture linked by %s",
  async (photoId) => {
    await savedCapture(photoId);
    await repository.softDeleteSavedWork("work", 2, owner);

    await syncArtworkAlbums(context, "token", () => true);

    for (const path of ["photos/original.jpg", "crops/model.jpg", "crops/model.preview.jpg", "labels/label.jpg"]) {
      expect(mockRemove).toHaveBeenCalledWith(path);
    }
    expect(await getPendingScan("capture", owner)).toBeUndefined();
    expect(db.select().from(artworkPhotos).get()).toMatchObject({ path: null });
  },
);

it.each(["capture", "legacy-photo"])(
  "retries cleanup for %s after a file deletion fails and its album path is cleared",
  async (photoId) => {
    await savedCapture(photoId);
    await repository.softDeleteSavedWork("work", 2, owner);
    db.update(artworkPhotos).set({ path: null }).where(eq(artworkPhotos.localId, photoId)).run();
    mockRemove.mockImplementationOnce(() => {
      throw new Error("File could not be deleted");
    });

    await expect(syncArtworkAlbums(context, "token", () => true)).rejects.toThrow("File could not be deleted");
    expect(await getPendingScan("capture", owner)).toBeDefined();
    mockRemove.mockReset();

    await syncArtworkAlbums(context, "token", () => true);

    expect(mockRemove).toHaveBeenCalledWith("crops/model.jpg");
    expect(mockRemove).toHaveBeenCalledWith("labels/label.jpg");
    expect(await getPendingScan("capture", owner)).toBeUndefined();
  },
);

it("keeps a label file referenced by another live scan while retiring the deleted capture", async () => {
  await savedCapture();
  const capture = (await getPendingScan("capture", owner))!;
  await enqueuePendingScan({ ...capture, localId: "unsaved", photoPath: "other.jpg", cropPath: "other-crop.jpg" });
  await repository.softDeleteSavedWork("work", 2, owner);

  await syncArtworkAlbums(context, "token", () => true);

  expect(mockRemove).not.toHaveBeenCalledWith("labels/label.jpg");
  expect(await getPendingScan("capture", owner)).toBeUndefined();
  expect(await getPendingScan("unsaved", owner)).toBeDefined();
});

it("preserves a live artwork's shared recognition source and retires it after the last artwork is deleted", async () => {
  await savedCapture();
  saveArtworkSession(
    "other-work",
    { localId: "other-work", title: "Painting", artist: "", savedAt: 1, syncedAt: 1 },
    [{ localId: "other-photo", savedLocalId: "other-work", kind: "full", capturedAt: 1, path: "photos/original.jpg" }],
    undefined,
    owner,
  );
  db.update(artworkPhotos).set({ storageId: "cloud" }).where(eq(artworkPhotos.localId, "other-photo")).run();
  await repository.softDeleteSavedWork("work", 2, owner);

  await syncArtworkAlbums(context, "token", () => true);

  expect(mockRemove).not.toHaveBeenCalled();
  expect(pendingSavedRecognition(owner)).toEqual([{ localId: "other-work", sourceLocalId: "capture" }]);
  expect(await getPendingScan("capture", owner)).toBeDefined();

  await repository.softDeleteSavedWork("other-work", 3, owner);
  await syncArtworkAlbums(context, "token", () => true);

  expect(mockRemove).toHaveBeenCalledWith("crops/model.jpg");
  expect(await getPendingScan("capture", owner)).toBeUndefined();
});

it("retires only the selected owner's capture and preserves files referenced by another account", async () => {
  await savedCapture();
  const capture = (await getPendingScan("capture", owner))!;
  const otherOwner = "account:other";
  await enqueuePendingScan({ ...capture, cropPath: "crops/other-model.jpg" }, otherOwner);
  const otherCapture = await getPendingScan("capture", otherOwner);
  await repository.softDeleteSavedWork("work", 2, owner);

  await syncArtworkAlbums(context, "token", () => true);

  expect(await getPendingScan("capture", owner)).toBeUndefined();
  expect(await getPendingScan("capture", otherOwner)).toEqual(otherCapture);
  expect(mockRemove).not.toHaveBeenCalledWith("photos/original.jpg");
  expect(mockRemove).not.toHaveBeenCalledWith("labels/label.jpg");
  expect(mockRemove).not.toHaveBeenCalledWith("crops/other-model.jpg");
  expect(mockRemove).toHaveBeenCalledWith("crops/model.jpg");
});

it.each([
  ["in sync", 1],
  ["with an edit still to send", null],
])("keeps a capture %s whose photo a merge moved to the target save", async (_state, photoSyncedAt) => {
  await savedCapture();
  saveArtworkSession(
    "target",
    { localId: "target", title: "Water Lilies", artist: "Monet", savedAt: 1 },
    [],
    undefined,
    owner,
  );
  db.update(savedWorks).set({ syncedAt: 1 }).run();
  db.update(artworkPhotos).set({ storageId: "cloud", syncedAt: photoSyncedAt }).run();
  const deviceOwner = { kind: "device" as const, deviceId: "device" as Id<"devices"> };
  const source: Doc<"collections"> = {
    _id: "source" as Id<"collections">,
    _creationTime: 1,
    owner: deviceOwner,
    localId: "work",
    savedAt: 1,
    snapshot: { title: "Water Lilies", artist: "Monet" },
    updatedAt: 3,
    updatedBy: "sibling" as Id<"devices">,
    changeVersion: 3,
    deletedAt: 3,
  };
  const moved: Doc<"artworkPhotos"> = {
    _id: "photo" as Id<"artworkPhotos">,
    _creationTime: 1,
    owner: deviceOwner,
    localId: "capture",
    saveId: "target-save" as Id<"collections">,
    savedLocalId: "target",
    kind: "full",
    capturedAt: 1,
    storageId: "cloud" as Id<"files">,
    updatedAt: 3,
    changeVersion: 2,
  };
  // The journal delivers the merged source's tombstone before album sync delivers the photo's move.
  await repository.upsertFromRemote([source], owner);
  mockMutation.mockResolvedValueOnce({ ...emptyAlbumPage, photos: [moved], checkpoint: 3 });

  await syncArtworkAlbums(context, "token", () => true);

  expect(mockRemove).not.toHaveBeenCalled();
  expect(await getPendingScan("capture", owner)).toBeDefined();
  expect(db.select().from(artworkPhotos).all()).toEqual([
    expect.objectContaining({ savedLocalId: "target", path: "photos/original.jpg", deletedAt: null, syncedAt: 3 }),
  ]);
});
