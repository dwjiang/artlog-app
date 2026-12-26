import { db } from "@/db/client";
import { artworkPhotos, savedWorks } from "@/db/schema";
import { photoTransferNeeded } from "@/lib/files/photo-transfer-needed";
import { readStoredFiles } from "@/lib/files/stored-files";
import { reportError } from "@/lib/observability";

import { albumPhotoTransfers } from "./artwork-album";
import { listPhotoTransfers } from "./saved-works";

jest.mock("@/db/client");
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));

const mockFiles = new Set<string>();
const mockChecked = new Set<string>();
jest.mock("expo-file-system", () => ({
  Paths: { document: "file:///documents" },
  Directory: class {
    uri: string;
    constructor(...parts: string[]) {
      this.uri = parts.join("/");
    }
    get exists() {
      return [...mockFiles].some((uri) => uri.startsWith(`${this.uri}/`));
    }
    listAsRecords() {
      if (!this.exists) throw new Error("Folder not found");
      return [...mockFiles]
        .filter((uri) => uri.startsWith(`${this.uri}/`))
        .map((uri) => ({ isDirectory: uri.endsWith("/"), uri }));
    }
  },
  File: class {
    uri: string;
    constructor(...parts: string[]) {
      this.uri = parts.join("/");
    }
    get exists() {
      mockChecked.add(this.uri);
      return mockFiles.has(this.uri);
    }
  },
}));

const owner = "device:one";

/** Artworks whose photo and crop are on this phone and on the server. */
function transferredWorks(count: number) {
  for (let index = 0; index < count; index++) {
    const localId = String(index).padStart(3, "0");
    db.insert(savedWorks)
      .values({
        owner,
        localId,
        title: "Water Lilies",
        artist: "Claude Monet",
        savedAt: index,
        syncedAt: 1,
        cropPath: `crops/${localId}.jpg`,
        cropStorageId: `crop-${localId}`,
      })
      .run();
    db.insert(artworkPhotos)
      .values({
        owner,
        localId,
        savedLocalId: localId,
        kind: "full",
        capturedAt: index,
        syncedAt: 1,
        path: `photos/${localId}.jpg`,
        storageId: `photo-${localId}` as never,
      })
      .run();
    mockFiles.add(`file:///documents/crops/${localId}.jpg`).add(`file:///documents/photos/${localId}.jpg`);
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  db.delete(artworkPhotos).run();
  db.delete(savedWorks).run();
  mockFiles.clear();
  mockChecked.clear();
});

it("checks no file on its own when every photo is in place", async () => {
  transferredWorks(100);

  expect(await listPhotoTransfers(owner)).toEqual([]);
  expect(albumPhotoTransfers(owner)).toEqual([]);

  expect(mockChecked.size).toBe(0);
  // Folders this phone has not needed yet are not a failure.
  expect(reportError).not.toHaveBeenCalled();
});

it("downloads again every photo whose file is gone, looking for one batch at a time", async () => {
  transferredWorks(100);
  mockFiles.clear();

  const crops = await listPhotoTransfers(owner);
  const photos = albumPhotoTransfers(owner);
  expect([crops.length, photos.length]).toEqual([20, 20]);
  // One look for each crop, and one each for a photo and the original it may have left behind.
  expect(mockChecked.size).toBe(60);

  expect((await listPhotoTransfers(owner, crops.at(-1)!.localId))[0]!.localId).toBe("020");
  expect(albumPhotoTransfers(owner, "098").map((photo) => photo.localId)).toEqual(["099"]);
});

it("lists only the asked owner's photos for transfer", async () => {
  transferredWorks(1);
  mockFiles.clear();

  expect(await listPhotoTransfers("account:other")).toEqual([]);
  expect(albumPhotoTransfers("account:other")).toEqual([]);
  expect([await listPhotoTransfers(owner), albumPhotoTransfers(owner)].map((rows) => rows.length)).toEqual([1, 1]);
});

it("finds a photo that arrived after the folders were read", () => {
  const stored = readStoredFiles();
  mockFiles.add("file:///documents/photos/000.jpg");

  expect(photoTransferNeeded("photos/000.jpg", "photo-000", "album", stored)).toBe(false);
});

it("knows a stored photo whose name an address has to escape", () => {
  mockFiles.add("file:///documents/collection-photos/account%253Aabc-1.jpg");
  mockFiles.add("file:///documents/photos/caf%C3%A9%20au%20lait.jpg");
  mockFiles.add("file:///documents/photos/folder/");
  const stored = readStoredFiles();

  expect(stored("collection-photos/account%3Aabc-1.jpg")).toBe(true);
  expect(stored("photos/café au lait.jpg")).toBe(true);
  expect(stored("photos/other.jpg")).toBe(false);
  expect(stored("photos/")).toBe(false);
});

it("does not take a crop for the photo of the same name", async () => {
  transferredWorks(2);
  mockFiles.delete("file:///documents/photos/001.jpg");

  expect(albumPhotoTransfers(owner).map((photo) => photo.localId)).toEqual(["001"]);
  expect(await listPhotoTransfers(owner)).toEqual([]);
});

it("does not download a photo again while its original waits to be put back", () => {
  transferredWorks(2);
  mockFiles.delete("file:///documents/photos/001.jpg");
  mockFiles.add("file:///documents/photos/001.jpg.original");

  expect(albumPhotoTransfers(owner)).toEqual([]);
});
