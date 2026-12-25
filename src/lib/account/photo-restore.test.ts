import { act, renderHook } from "@testing-library/react-native";
import { eq } from "drizzle-orm";

import { db } from "@/db/client";
import { editArtworkPhoto, findArtworkPhoto } from "@/db/repos/artwork-album";
import { listMissingAlbumPhotos, listMissingCrops } from "@/db/repos/missing-pictures";
import * as saves from "@/db/repos/saved-works";
import { artworkPhotos, savedWorks } from "@/db/schema";

import type { Id } from "../../../convex/_generated/dataModel";
import { useCropDownloadFailed } from "./crop-download-failures";
import { switchOwner } from "./owner-store";
import { restorePhotos } from "./photo-restore";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
const mockFreeSpace = jest.fn();
jest.mock("expo-file-system", () => ({
  Paths: {
    document: "file:///documents",
    get availableDiskSpace() {
      return mockFreeSpace();
    },
  },
  File: class {
    exists = true;
  },
}));
const mockDownload = jest.fn();
const mockRemove = jest.fn();
jest.mock("./photo-transfer", () => ({
  downloadCollectionPhoto: (...[token, scope, saveId, kind, storageId, photoId]: string[]) =>
    mockDownload(storageId, { token, scope, saveId, kind, photoId }),
  removePhotoFile: (path: string) => mockRemove(path),
}));
const mockReport = jest.fn();
jest.mock("./photo-transfer-failures", () => ({
  reportTransferFailure: (...args: unknown[]) => mockReport(...args),
}));

const owner = "device:test-installation";
const context = { owner, scope: "scope", deviceId: "device" as Id<"devices">, accountId: null };
const onStored = jest.fn();
const restore = (isCurrent = () => true) => restorePhotos(context, "token", isCurrent, onStored);

/** An artwork on the server, saved at `savedAt`, whose crop and full photo this phone does not have. */
function remoteWork(localId: string, savedAt = 1, fields: Partial<typeof savedWorks.$inferInsert> = {}) {
  const row = { owner, localId, title: "Water Lilies", artist: "Monet", savedAt, syncedAt: 1 };
  db.insert(savedWorks)
    .values({ ...row, cropStorageId: `crop-${localId}`, ...fields })
    .run();
  db.insert(artworkPhotos)
    .values({
      owner: fields.owner ?? owner,
      localId: `photo-${localId}`,
      savedLocalId: localId,
      kind: "full",
      capturedAt: savedAt,
      storageId: `full-${localId}`,
      syncedAt: 1,
    })
    .run();
}
const requested = () => mockDownload.mock.calls.map(([storageId]) => storageId);
const removed = () => mockRemove.mock.calls.map(([path]) => path as string).toSorted((a, b) => a.localeCompare(b));
const missing = () =>
  [
    ...listMissingCrops(owner, [], 100).map((work) => work.storageId),
    ...listMissingAlbumPhotos(owner, [], 100).map((photo) => photo.storageId),
  ].toSorted((a, b) => a.localeCompare(b));

beforeEach(() => {
  // Leaving the account forgets which downloads failed in an earlier test.
  switchOwner("account:other", "scope");
  switchOwner(owner, "scope");
  db.delete(artworkPhotos).run();
  db.delete(savedWorks).run();
  jest.clearAllMocks();
  mockFreeSpace.mockReturnValue(10 ** 10);
  mockDownload.mockReset().mockImplementation(async (storageId) => `collection-photos/${storageId}.jpg`);
});

it("brings back every small crop before any full photo, newest first, a few at a time", async () => {
  for (let i = 0; i < 30; i++) remoteWork(String(i), i);
  let running = 0;
  let most = 0;
  mockDownload.mockImplementation(async (storageId) => {
    most = Math.max(most, ++running);
    await Promise.resolve();
    running--;
    return `collection-photos/${storageId}.jpg`;
  });
  await restore();
  const newestFirst = Array.from({ length: 30 }, (_, i) => 29 - i);
  expect(requested()).toEqual([...newestFirst.map((i) => `crop-${i}`), ...newestFirst.map((i) => `full-${i}`)]);
  expect(most).toBe(4);
  const request = { token: "token", scope: "scope", saveId: "7" };
  expect(mockDownload).toHaveBeenCalledWith("crop-7", { ...request, kind: "crop" });
  expect(mockDownload).toHaveBeenCalledWith("full-7", { ...request, kind: "photo", photoId: "photo-7" });
  expect(await saves.getSavedWork("7")).toMatchObject({ cropPath: "collection-photos/crop-7.jpg", photoPath: null });
  expect(findArtworkPhoto("photo-7")).toMatchObject({ path: "collection-photos/full-7.jpg" });
  mockDownload.mockClear();
  await restore();
  expect(mockDownload).not.toHaveBeenCalled();
});

it("writes a round of pictures at once, because each write makes every open screen reread the collection", async () => {
  for (let i = 0; i < 30; i++) remoteWork(String(i), i);
  const write = jest.spyOn(db, "transaction");
  await restore();
  expect(missing()).toEqual([]);
  expect(write).toHaveBeenCalledTimes(4);
  expect(onStored).toHaveBeenCalledTimes(4);
  write.mockRestore();
});

it("fetches the crops of artworks that arrive during a restore ahead of the photos still waiting", async () => {
  for (let i = 0; i < 40; i++) remoteWork(String(i), i);
  mockDownload.mockImplementation(async (storageId) => {
    if (storageId === "full-39") remoteWork("late", 0);
    return `collection-photos/${storageId}.jpg`;
  });
  await restore();
  expect(requested().indexOf("crop-late")).toBeLessThan(requested().indexOf("full-0"));
  expect(missing()).toEqual([]);
});

it("downloads the crop of an artwork whose edit is still waiting to sync", async () => {
  remoteWork("a", 1, { syncedBy: "device" as Id<"devices"> });
  saves.editSavedWork("a", { title: "Renamed", artist: "", date: null, medium: null });
  await restore();
  expect(await saves.getSavedWork("a")).toMatchObject({ syncedAt: null, cropPath: "collection-photos/crop-a.jpg" });
});

it.each(["The network connection was lost.", "Die Netzwerkverbindung wurde unterbrochen."])(
  "stops when the connection drops and later fetches only what is missing: %s",
  async (reason) => {
    for (let i = 0; i < 30; i++) remoteWork(String(i), i);
    let answered = 0;
    mockDownload.mockImplementation(async (storageId) => {
      if (++answered > 12) throw new Error(`Unable to download a file: ${reason}`);
      return `collection-photos/${storageId}.jpg`;
    });
    await expect(restore()).rejects.toThrow(reason);
    expect(answered).toBeLessThanOrEqual(16);
    expect(mockReport).not.toHaveBeenCalled();
    expect(missing()).toHaveLength(48);

    mockDownload.mockReset().mockImplementation(async (storageId) => `collection-photos/${storageId}.jpg`);
    await restore();
    expect(mockDownload).toHaveBeenCalledTimes(48);
    expect(missing()).toEqual([]);
  },
);

/** Every download in `failing` is answered with `status`; the rest succeed. */
function serverFails(failing: { has(storageId: string): boolean }, status: number) {
  mockDownload.mockImplementation(async (storageId) => {
    if (failing.has(storageId)) throw new Error(`Unable to download a file: response has status ${status}`);
    return `collection-photos/${storageId}.jpg`;
  });
}

it("keeps restoring past pictures that are gone, reports them and tries them again on the next run", async () => {
  for (let i = 0; i < 30; i++) remoteWork(String(i), i);
  const failing = new Set(Array.from({ length: 24 }, (_, i) => `crop-${29 - i}`));
  serverFails(failing, 404);
  await expect(restore()).rejects.toThrow("status 404");
  expect(mockDownload).toHaveBeenCalledTimes(60);
  expect(new Set(missing())).toEqual(failing);
  expect(mockReport).toHaveBeenCalledWith(expect.objectContaining({ message: expect.any(String) }), "crop", "download");
  mockDownload.mockClear();
  failing.clear();
  await restore();
  expect(mockDownload).toHaveBeenCalledTimes(24);
});

it.each([
  ["crop", 401],
  ["crop", 503],
  ["full", 503],
])(
  "soon stops asking a server that answers every %s download with %s, then restores everything once it recovers",
  async (kind, status) => {
    for (let i = 0; i < 60; i++) remoteWork(String(i), i);
    serverFails({ has: (storageId) => storageId.startsWith(kind) }, status);
    const asked = () => requested().filter((storageId) => storageId.startsWith(kind)).length;
    await expect(restore()).rejects.toThrow(`status ${status}`);
    expect(asked()).toBeLessThan(24);
    onStored.mockClear();
    await expect(restore()).rejects.toThrow(`status ${status}`);
    expect(asked()).toBeLessThan(70);
    expect(onStored).not.toHaveBeenCalled();
    serverFails(new Set(), status);
    await restore();
    expect(missing()).toEqual([]);
  },
);

it.each([
  ["one picture", (age: number) => age === 0, 1],
  ["two of every three pictures", (age: number) => age % 3 > 0, 1],
  ["the 16 newest pictures", (age: number) => age < 16, 1],
  ["the 24 newest pictures", (age: number) => age < 24, 2],
])("gets the rest past %s the server always fails on", async (_name, broken, runs) => {
  for (let i = 0; i < 30; i++) remoteWork(String(i), i);
  const newestFirst = Array.from({ length: 30 }, (_, age) => `crop-${29 - age}`);
  const failing = new Set(newestFirst.filter((_, age) => broken(age)));
  serverFails(failing, 500);
  for (let run = 0; run < runs; run++) await expect(restore()).rejects.toThrow("status 500");
  expect(new Set(missing())).toEqual(failing);
});

it("leaves no unrecorded files when the phone cannot save a round", async () => {
  remoteWork("a");
  const write = jest.spyOn(db, "transaction").mockImplementationOnce(() => {
    throw new Error("database or disk is full");
  });
  await expect(restore()).rejects.toThrow("disk is full");
  expect(removed()).toEqual(["collection-photos/crop-a.jpg"]);
  write.mockRestore();
});

it("marks a crop that fails for good as unavailable until it downloads or the owner changes", async () => {
  remoteWork("a");
  const failed = await renderHook(() => useCropDownloadFailed("crop-a"));
  mockDownload.mockRejectedValueOnce(new Error("Network request failed"));
  await expect(restore()).rejects.toThrow("Network request failed");
  expect(failed.result.current).toBe(false);

  const gone = new Error("Unable to download a file: response has status 404");
  mockDownload.mockRejectedValueOnce(gone);
  await act(() => expect(restore()).rejects.toThrow("status 404"));
  expect(failed.result.current).toBe(true);
  await act(() => restore());
  expect(failed.result.current).toBe(false);

  await db.update(savedWorks).set({ cropPath: null });
  mockDownload.mockRejectedValueOnce(gone);
  await act(() => expect(restore()).rejects.toThrow("status 404"));
  expect(failed.result.current).toBe(true);
  await act(() => switchOwner("account:other", "scope"));
  expect(failed.result.current).toBe(false);
});

it("stops instead of downloading a whole collection onto a full phone", async () => {
  for (let i = 0; i < 30; i++) remoteWork(String(i), i);
  mockFreeSpace.mockReturnValue(1024);
  mockDownload.mockRejectedValue(new Error("Unable to download a file: No space left on device"));
  await expect(restore()).rejects.toThrow("No space left");
  expect(mockDownload.mock.calls.length).toBeLessThanOrEqual(4);
});

it("discards every download in flight when the person signs out or switches account", async () => {
  for (let i = 0; i < 30; i++) remoteWork(String(i), i);
  let current = true;
  const release: (() => void)[] = [];
  mockDownload.mockImplementation(
    (storageId) =>
      new Promise((resolve, reject) =>
        release.push(() =>
          storageId === "crop-26"
            ? reject(new Error("Unable to download a file: response has status 401"))
            : resolve(`collection-photos/${storageId}.jpg`),
        ),
      ),
  );
  const running = restore(() => current);
  await Promise.resolve();
  expect(release).toHaveLength(4);
  current = false;
  for (const done of release) done();
  await running;
  expect(mockDownload).toHaveBeenCalledTimes(4);
  expect(removed()).toEqual([27, 28, 29].map((i) => `collection-photos/crop-${i}.jpg`));
  expect(mockReport).not.toHaveBeenCalled();
  expect(missing()).toHaveLength(60);
});

it("lets waiting work run before it stores a round, and stores nothing if that was a sign-out", async () => {
  remoteWork("a");
  let current = true;
  mockDownload.mockImplementation(async (storageId) => {
    setTimeout(() => (current = false), 0);
    return `collection-photos/${storageId}.jpg`;
  });
  await restore(() => current);
  expect(missing()).toEqual(["crop-a", "full-a"]);
  expect(removed()).toEqual(["collection-photos/crop-a.jpg"]);
  expect(onStored).not.toHaveBeenCalled();
});

it("leaves another account's pictures on this phone alone, even for the same artwork", async () => {
  const other = "account:other";
  remoteWork("same", 1, { owner: other });
  await restore();
  expect(mockDownload).not.toHaveBeenCalled();
  remoteWork("same");
  await restore();
  expect(await saves.getSavedWork("same")).toMatchObject({ cropPath: "collection-photos/crop-same.jpg" });
  expect(await saves.getSavedWork("same", other)).toMatchObject({ cropPath: null });
  expect(findArtworkPhoto("photo-same", other)).toMatchObject({ path: null });
});

it("asks only for pictures the server will send: accepted, and of artworks that are still here", async () => {
  remoteWork("deleted", 1, { deletedAt: 2 });
  remoteWork("unaccepted", 1, { syncedAt: null });
  remoteWork("moving-photo", 1, { cropPath: "crop.jpg" });
  db.update(artworkPhotos).set({ syncedAt: null }).where(eq(artworkPhotos.localId, "photo-moving-photo")).run();
  await restore();
  expect(mockDownload).not.toHaveBeenCalled();
});

it("discards a picture whose artwork, photo or crop changed during its download", async () => {
  remoteWork("deleted", 3);
  remoteWork("edited", 2);
  remoteWork("photo-deleted", 1);
  remoteWork("edited-elsewhere", 4);
  mockDownload.mockImplementation(async (storageId) => {
    if (storageId === "crop-deleted") await saves.softDeleteSavedWork("deleted");
    if (storageId === "crop-edited") saves.replaceSavedCrop("edited", "edited.jpg", null, null);
    if (storageId === "crop-edited-elsewhere") {
      const edited = eq(savedWorks.localId, "edited-elsewhere");
      db.update(savedWorks).set({ cropStorageId: "crop-newer" }).where(edited).run();
    }
    if (storageId === "full-edited-elsewhere") {
      const withdrawn = eq(artworkPhotos.localId, "photo-edited-elsewhere");
      db.update(artworkPhotos).set({ storageId: null }).where(withdrawn).run();
    }
    if (storageId === "full-photo-deleted") editArtworkPhoto("photo-photo-deleted", { deletedAt: 2 });
    return `collection-photos/${storageId}.jpg`;
  });
  await restore();
  expect(await saves.getSavedWork("deleted")).toMatchObject({ cropPath: null, deletedAt: expect.any(Number) });
  expect(await saves.getSavedWork("edited")).toMatchObject({ cropPath: "edited.jpg" });
  expect(await saves.getSavedWork("edited-elsewhere")).toMatchObject({ cropPath: "collection-photos/crop-newer.jpg" });
  expect(findArtworkPhoto("photo-edited-elsewhere")).toMatchObject({ path: null, storageId: null });
  expect(findArtworkPhoto("photo-photo-deleted")).toMatchObject({ path: null, deletedAt: 2 });
  expect(removed()).toEqual([
    "collection-photos/crop-deleted.jpg",
    "collection-photos/crop-edited-elsewhere.jpg",
    "collection-photos/crop-edited.jpg",
    "collection-photos/full-edited-elsewhere.jpg",
    "collection-photos/full-photo-deleted.jpg",
  ]);
  expect(requested()).not.toContain("full-deleted");
});
