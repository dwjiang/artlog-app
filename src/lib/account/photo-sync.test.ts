import * as Sentry from "@sentry/react-native";
import { act, renderHook } from "@testing-library/react-native";

import { db } from "@/db/client";
import * as repo from "@/db/repos/saved-works";
import { savedWorks } from "@/db/schema";

import type { Id } from "../../../convex/_generated/dataModel";
import { useCropDownloadFailed } from "./crop-download-failures";
import { switchOwner } from "./owner-store";
import { syncCollectionPhotos, type PhotoSyncDependencies } from "./photo-sync";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("expo-file-system", () => ({
  Paths: { document: "file:///documents" },
  File: class {
    exists = true;
  },
}));
let deps: PhotoSyncDependencies;
const upload = jest.fn();
const download = jest.fn();
const removeDownload = jest.fn();
const cropStorageId = "cloud-crop" as string;
beforeEach(async () => {
  await db.delete(savedWorks);
  jest.clearAllMocks();
  upload.mockReset();
  download.mockReset();
  upload.mockImplementation(async () => ({
    storageId: cropStorageId,
    photoUpdatedAt: 1,
  }));
  download.mockImplementation(async (localId, kind) => `collection-photos/${localId}-${kind}.jpg`);
  deps = { ...repo, upload, download, removeFile: removeDownload };
});

it("backs up only the crop independently of metadata sync and never uploads it again once acknowledged", async () => {
  await repo.insertSavedWork({
    localId: "a",
    title: "Painting",
    artist: "",
    savedAt: 1,
    syncedAt: 1,
    photoPath: "photo.jpg",
    cropPath: "crop.jpg",
  });
  await syncCollectionPhotos(deps);
  // The full photo is an album row, so it must not be uploaded a second time as the save's photo.
  expect(upload.mock.calls).toEqual([["a", "crop", "crop.jpg"]]);
  expect(await repo.getSavedWork("a")).toMatchObject({
    cropStorageId,
    photoPath: "photo.jpg",
    syncedAt: 1,
  });
  await syncCollectionPhotos(deps);
  expect(upload).toHaveBeenCalledTimes(1);
});

it("retries a failed crop without blocking another work", async () => {
  for (const localId of ["a", "b"]) {
    await repo.insertSavedWork({
      localId,
      title: "Painting",
      artist: "",
      savedAt: 1,
      syncedAt: 1,
      photoPath: `${localId}.jpg`,
      cropPath: `${localId}-crop.jpg`,
    });
  }
  upload.mockImplementation(async (localId) => {
    if (localId === "a") throw new Error("offline");
    return { storageId: cropStorageId, photoUpdatedAt: 1 };
  });
  await expect(syncCollectionPhotos(deps)).rejects.toThrow("offline");
  expect(await repo.getSavedWork("b")).toMatchObject({ cropStorageId });
  upload.mockClear();
  upload.mockResolvedValue({ storageId: cropStorageId, photoUpdatedAt: 1 });
  await syncCollectionPhotos(deps);
  expect(upload.mock.calls).toEqual([["a", "crop", "a-crop.jpg"]]);
});

it("downloads an imported crop into a persistent local path and retries after a failed download", async () => {
  await repo.insertSavedWork({
    localId: "a",
    title: "Painting",
    artist: "",
    savedAt: 1,
    syncedAt: 1,
    cropStorageId,
  });
  download.mockRejectedValueOnce(new Error("offline"));
  await expect(syncCollectionPhotos(deps)).rejects.toThrow("offline");
  expect(await repo.getSavedWork("a")).toMatchObject({
    cropPath: null,
    photoPath: null,
  });
  download.mockClear();
  await syncCollectionPhotos(deps);
  expect(download.mock.calls).toEqual([["a", "crop", cropStorageId]]);
  expect(await repo.getSavedWork("a")).toMatchObject({
    cropPath: "collection-photos/a-crop.jpg",
    photoPath: null,
  });
  expect(upload).not.toHaveBeenCalled();
});

it("reports a persistent crop failure even when a later transfer fails offline", async () => {
  for (const localId of ["a", "b"]) {
    await repo.insertSavedWork({
      localId,
      title: "Painting",
      artist: "",
      savedAt: 1,
      syncedAt: 1,
      cropPath: `${localId}-crop.jpg`,
    });
  }
  const corrupt = new Error("Crop decoder could not read the saved image");
  const offline = new Error("Network request failed");
  upload.mockRejectedValueOnce(corrupt).mockRejectedValueOnce(offline);
  await expect(syncCollectionPhotos(deps)).rejects.toBe(offline);
  expect(upload).toHaveBeenCalledTimes(2);
  expect(Sentry.captureException).toHaveBeenCalledTimes(1);
  expect(Sentry.captureException).toHaveBeenCalledWith(
    expect.objectContaining({ message: corrupt.message }),
    expect.objectContaining({
      tags: { operation: "sync.photos" },
      contexts: { operation: { kind: "crop", direction: "upload" } },
    }),
  );
  expect(await repo.listPhotoTransfers()).toHaveLength(2);
});

it("discards a download completed after sign-out without writing paths or starting another transfer", async () => {
  let active = true;
  await repo.insertSavedWork({
    localId: "a",
    title: "Painting",
    artist: "",
    savedAt: 1,
    syncedAt: 1,
    cropStorageId,
  });
  download.mockImplementationOnce(async () => {
    active = false;
    return "collection-photos/discard.jpg";
  });
  await syncCollectionPhotos(deps, () => active);
  expect(await repo.getSavedWork("a")).toMatchObject({
    photoPath: null,
    cropPath: null,
  });
  expect(removeDownload).toHaveBeenCalledWith("collection-photos/discard.jpg");
  expect(download).toHaveBeenCalledTimes(1);
});

it("does not restore a crop when its saved work is deleted during transfer", async () => {
  await repo.insertSavedWork({
    localId: "a",
    title: "Painting",
    artist: "",
    savedAt: 1,
    syncedAt: 1,
    cropStorageId,
  });
  download.mockImplementationOnce(async () => {
    await repo.softDeleteSavedWork("a");
    return "collection-photos/deleted.jpg";
  });
  await syncCollectionPhotos(deps);
  expect(await repo.getSavedWork("a")).toMatchObject({
    cropPath: null,
    deletedAt: expect.any(Number),
  });
  expect(removeDownload).toHaveBeenCalledWith("collection-photos/deleted.jpg");
});

it("does not acknowledge an upload across an account change", async () => {
  let active = true;
  await repo.insertSavedWork({
    localId: "a",
    title: "Painting",
    artist: "",
    savedAt: 1,
    syncedAt: 1,
    cropPath: "crop.jpg",
  });
  upload.mockImplementationOnce(async () => {
    active = false;
    return { storageId: cropStorageId, photoUpdatedAt: 1 };
  });
  await syncCollectionPhotos(deps, () => active);
  expect(await repo.getSavedWork("a")).toMatchObject({ cropStorageId: null });
});

it("drains more than one batch of queued crops", async () => {
  await db.insert(savedWorks).values(
    Array.from({ length: 21 }, (_, i) => ({
      owner: "device:test-installation",
      localId: String(i),
      title: "Painting",
      artist: "",
      savedAt: i,
      syncedAt: 1,
      cropPath: `${i}.jpg`,
    })),
  );
  await syncCollectionPhotos(deps);
  expect(upload).toHaveBeenCalledTimes(21);
  expect(await repo.listPhotoTransfers()).toEqual([]);
});

it("reaches healthy crops beyond a full batch of failures on every retry", async () => {
  await db.insert(savedWorks).values(
    Array.from({ length: 21 }, (_, i) => ({
      owner: "device:test-installation",
      localId: String(i).padStart(2, "0"),
      title: "Painting",
      artist: "",
      savedAt: i,
      syncedAt: 1,
      cropPath: `${i}.jpg`,
    })),
  );
  upload.mockImplementation(async (localId) => {
    if (localId !== "20") throw new Error("missing image");
    return { storageId: cropStorageId, photoUpdatedAt: 1 };
  });

  await expect(syncCollectionPhotos(deps)).rejects.toThrow("missing image");
  await expect(syncCollectionPhotos(deps)).rejects.toThrow("missing image");

  expect(await repo.getSavedWork("20")).toMatchObject({ cropStorageId });
  expect(upload.mock.calls.filter(([id]) => id === "20")).toHaveLength(1);
});

it.each(["Network request failed", "Photo upload failed with HTTP 429"])(
  "stops the crop sweep after %s before attempting the remaining backlog",
  async (message) => {
    await db.insert(savedWorks).values(
      Array.from({ length: 21 }, (_, i) => ({
        owner: "device:test-installation",
        localId: String(i).padStart(2, "0"),
        title: "Painting",
        artist: "",
        savedAt: i,
        syncedAt: 1,
        cropPath: `${i}.jpg`,
      })),
    );
    upload.mockRejectedValue(new Error(message));

    await expect(syncCollectionPhotos(deps)).rejects.toThrow(message);

    expect(upload).toHaveBeenCalledTimes(1);
    expect(await repo.getSavedWork("20")).toMatchObject({ cropStorageId: null });
  },
);

it("cleans up deleted local photos while keeping a file used by another saved work", async () => {
  await repo.insertSavedWork({
    localId: "a",
    title: "Painting",
    artist: "",
    savedAt: 1,
    photoPath: "shared.jpg",
    cropPath: "collection-photos/crop.jpg",
    deletedAt: 2,
  });
  await repo.insertSavedWork({
    localId: "b",
    title: "Painting",
    artist: "",
    savedAt: 1,
    photoPath: "shared.jpg",
  });
  await syncCollectionPhotos(deps);
  expect(removeDownload.mock.calls).toEqual([["collection-photos/crop.jpg"]]);
  expect(await repo.getSavedWork("a")).toMatchObject({
    photoPath: null,
    cropPath: null,
  });
  expect(await repo.getSavedWork("b")).toMatchObject({
    photoPath: "shared.jpg",
  });
});

it("does not acknowledge an old upload over a crop edited during transfer", async () => {
  await repo.insertSavedWork({
    localId: "a",
    title: "Painting",
    artist: "",
    savedAt: 1,
    syncedAt: 1,
    cropPath: "old.jpg",
  });
  upload.mockImplementationOnce(async () => {
    repo.replaceSavedCrop("a", "new.jpg", null, null);
    return { storageId: "old-storage", photoUpdatedAt: 1 };
  });
  upload.mockResolvedValueOnce({ storageId: "new-storage", photoUpdatedAt: 2 });
  await syncCollectionPhotos(deps);
  expect(upload.mock.calls).toEqual([
    ["a", "crop", "old.jpg"],
    ["a", "crop", "new.jpg"],
  ]);
  expect(await repo.getSavedWork("a")).toMatchObject({
    cropPath: "new.jpg",
    cropStorageId: "new-storage",
    photoUpdatedAt: 2,
  });
});

it("discards an old download when the user edits the crop during transfer", async () => {
  await repo.insertSavedWork({
    localId: "a",
    title: "Painting",
    artist: "",
    savedAt: 1,
    syncedAt: 1,
    cropStorageId,
  });
  download.mockImplementationOnce(async () => {
    repo.replaceSavedCrop("a", "edited.jpg", null, null);
    return "obsolete.jpg";
  });
  await syncCollectionPhotos(deps);
  expect(removeDownload).toHaveBeenCalledWith("obsolete.jpg");
  expect(await repo.getSavedWork("a")).toMatchObject({
    cropPath: "edited.jpg",
  });
});

it("leaves an unsynced save's crop until the server has the save", async () => {
  await repo.insertSavedWork({ localId: "a", title: "Painting", artist: "", savedAt: 1, cropPath: "crop.jpg" });
  await syncCollectionPhotos(deps);
  expect(upload).not.toHaveBeenCalled();
  await db.update(savedWorks).set({ syncedAt: 2 });
  await syncCollectionPhotos(deps);
  expect(upload.mock.calls).toEqual([["a", "crop", "crop.jpg"]]);
});

it("downloads the server crop of a save whose edit is still waiting to sync", async () => {
  await repo.insertSavedWork({
    localId: "a",
    title: "Painting",
    artist: "",
    savedAt: 1,
    syncedAt: 1,
    syncedBy: "device" as Id<"devices">,
    cropStorageId,
  });
  repo.editSavedWork("a", { title: "Renamed", artist: "", date: null, medium: null });
  await syncCollectionPhotos(deps);
  expect(download.mock.calls).toEqual([["a", "crop", cropStorageId]]);
  expect(await repo.getSavedWork("a")).toMatchObject({ syncedAt: null, cropPath: "collection-photos/a-crop.jpg" });
});

it("marks a crop download that fails for good as unavailable until a sweep downloads it or the owner changes", async () => {
  await repo.insertSavedWork({ localId: "a", title: "Painting", artist: "", savedAt: 1, syncedAt: 1, cropStorageId });
  const failed = await renderHook(() => useCropDownloadFailed(cropStorageId));
  download.mockRejectedValueOnce(new Error("Network request failed"));
  await expect(syncCollectionPhotos(deps)).rejects.toThrow("Network request failed");
  expect(failed.result.current).toBe(false);

  download.mockRejectedValueOnce(new Error("Unable to download a file: response has status 404"));
  await act(() => expect(syncCollectionPhotos(deps)).rejects.toThrow("status 404"));
  expect(failed.result.current).toBe(true);
  await act(() => syncCollectionPhotos(deps));
  expect(failed.result.current).toBe(false);

  await db.update(savedWorks).set({ cropPath: null });
  download.mockRejectedValueOnce(new Error("Unable to download a file: response has status 404"));
  await act(() => expect(syncCollectionPhotos(deps)).rejects.toThrow("status 404"));
  expect(failed.result.current).toBe(true);
  await act(() => switchOwner("account:other", "scope"));
  expect(failed.result.current).toBe(false);
});
