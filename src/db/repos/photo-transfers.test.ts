import { db } from "@/db/client";
import { artworkPhotos, savedWorks } from "@/db/schema";
import { readStoredFiles } from "@/lib/files/stored-files";

import { albumPhotoTransfers } from "./artwork-album";
import { listPhotoTransfers } from "./saved-works";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));

const mockFiles = new Set<string>();
const mockChecked = new Set<string>();
jest.mock("expo-file-system", () => ({
  Paths: {
    document: { uri: "file:///documents/" },
    info: (uri: string) => ({ exists: [...mockFiles].some((file) => file.startsWith(`${uri}/`)) }),
  },
  File: class {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = parts.map((part) => (typeof part === "string" ? part : part.uri)).join("");
    }
    get exists() {
      mockChecked.add(this.uri);
      return mockFiles.has(this.uri);
    }
  },
}));
jest.mock("expo-file-system/legacy", () => ({
  readDirectoryAsync: async (uri: string) =>
    [...mockFiles].filter((file) => file.startsWith(`${uri}/`)).map((file) => file.slice(uri.length + 1)),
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
  db.delete(artworkPhotos).run();
  db.delete(savedWorks).run();
  mockFiles.clear();
  mockChecked.clear();
});

it("checks no file on its own when every photo is in place", async () => {
  transferredWorks(100);

  expect(await listPhotoTransfers(owner)).toEqual([]);
  expect(albumPhotoTransfers(owner, undefined, await readStoredFiles())).toEqual([]);

  expect(mockChecked.size).toBe(0);
});

it("downloads again every photo whose file is gone, looking for one batch at a time", async () => {
  transferredWorks(100);
  mockFiles.clear();
  const stored = await readStoredFiles();

  const crops = await listPhotoTransfers(owner);
  const photos = albumPhotoTransfers(owner, undefined, stored);
  expect([crops.length, photos.length]).toEqual([20, 20]);
  // One look for each crop, and one each for a photo and the original it may have left behind.
  expect(mockChecked.size).toBe(60);

  expect((await listPhotoTransfers(owner, crops.at(-1)!.localId))[0]!.localId).toBe("020");
  expect(albumPhotoTransfers(owner, "098", stored).map((photo) => photo.localId)).toEqual(["099"]);
});

it("finds a photo that arrived after the folders were read", async () => {
  transferredWorks(1);
  mockFiles.clear();
  const stored = await readStoredFiles();
  mockFiles.add("file:///documents/photos/000.jpg");

  expect(albumPhotoTransfers(owner, undefined, stored)).toEqual([]);
});

it("does not download a photo again while its original waits to be put back", async () => {
  transferredWorks(2);
  mockFiles.delete("file:///documents/photos/001.jpg");
  mockFiles.add("file:///documents/photos/001.jpg.original");

  expect(albumPhotoTransfers(owner, undefined, await readStoredFiles())).toEqual([]);
});
