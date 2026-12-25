import * as Sentry from "@sentry/react-native";
import { act, renderHook } from "@testing-library/react-native";

import { db } from "@/db/client";
import * as repo from "@/db/repos/saved-works";
import { savedWorks } from "@/db/schema";

import { useCropDownloadFailed } from "./crop-download-failures";
import { syncCollectionPhotos, type PhotoSyncDependencies } from "./photo-sync";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("expo-file-system", () => ({
  Paths: { document: "file:///documents" },
  File: class {
    exists: boolean;
    constructor(_directory: string, path: string) {
      this.exists = !path.startsWith("gone");
    }
  },
}));
let deps: PhotoSyncDependencies;
const upload = jest.fn();
const download = jest.fn();
const removeFile = jest.fn();
const cropStorageId = "cloud-crop" as string;
beforeEach(async () => {
  await db.delete(savedWorks);
  jest.clearAllMocks();
  upload.mockReset();
  upload.mockImplementation(async () => ({
    storageId: cropStorageId,
    photoUpdatedAt: 1,
  }));
  download.mockReset().mockResolvedValue("collection-photos/again.jpg");
  deps = { ...repo, upload, download, removeFile };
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
  expect(removeFile.mock.calls).toEqual([["collection-photos/crop.jpg"]]);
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

describe("downloading a crop again after its file vanished", () => {
  beforeEach(() =>
    repo.insertSavedWork({
      localId: "a",
      title: "Painting",
      artist: "",
      savedAt: 1,
      syncedAt: 1,
      cropPath: "gone.jpg",
      cropStorageId,
    }),
  );

  it.each([
    ["signs out", async (signOut: () => void) => signOut(), { cropPath: "gone.jpg" }],
    ["deletes the artwork", () => repo.softDeleteSavedWork("a"), { deletedAt: expect.any(Number) }],
    ["edits the crop", async () => repo.replaceSavedCrop("a", "edited.jpg", null, null), { cropPath: "edited.jpg" }],
  ])("discards the file when the person %s meanwhile", async (_name, change, kept) => {
    let current = true;
    download.mockImplementationOnce(async () => {
      await change(() => (current = false));
      return "collection-photos/again.jpg";
    });
    await syncCollectionPhotos(deps, () => current);
    expect(download.mock.calls).toEqual([["a", "crop", cropStorageId]]);
    expect(removeFile).toHaveBeenCalledWith("collection-photos/again.jpg");
    expect(await repo.getSavedWork("a")).toMatchObject(kept);
  });

  it("marks the crop unavailable until a later sweep downloads it", async () => {
    const failed = await renderHook(() => useCropDownloadFailed(cropStorageId));
    download.mockRejectedValueOnce(new Error("Network request failed"));
    await expect(syncCollectionPhotos(deps)).rejects.toThrow("Network request failed");
    expect(failed.result.current).toBe(false);
    download.mockRejectedValueOnce(new Error("Unable to download a file: response has status 404"));
    await act(() => expect(syncCollectionPhotos(deps)).rejects.toThrow("status 404"));
    expect(failed.result.current).toBe(true);
    await act(() => syncCollectionPhotos(deps));
    expect(failed.result.current).toBe(false);
    expect(await repo.getSavedWork("a")).toMatchObject({ cropPath: "collection-photos/again.jpg" });
  });
});

it("leaves a crop this phone never stored to the restore, so it is not downloaded twice", async () => {
  await repo.insertSavedWork({ localId: "a", title: "Painting", artist: "", savedAt: 1, syncedAt: 1, cropStorageId });
  await syncCollectionPhotos(deps);
  expect(download).not.toHaveBeenCalled();
});

it("leaves an unsynced save's crop until the server has the save", async () => {
  await repo.insertSavedWork({ localId: "a", title: "Painting", artist: "", savedAt: 1, cropPath: "crop.jpg" });
  await syncCollectionPhotos(deps);
  expect(upload).not.toHaveBeenCalled();
  await db.update(savedWorks).set({ syncedAt: 2 });
  await syncCollectionPhotos(deps);
  expect(upload.mock.calls).toEqual([["a", "crop", "crop.jpg"]]);
});
