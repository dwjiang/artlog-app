import * as Sentry from "@sentry/react-native";
import { ConvexError } from "convex/values";

import { db } from "@/db/client";
import { editArtworkPhoto, findArtworkPhoto, pendingAlbum, selectArtworkPhotos } from "@/db/repos/artwork-album";
import { insertSavedWork } from "@/db/repos/saved-works";
import { artworkPhotos, artworkEncounters, savedWorks, settings, visits } from "@/db/schema";

import type { Id } from "../../../convex/_generated/dataModel";
import { syncArtworkAlbums } from "./album-sync";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("expo-file-system", () => ({
  Paths: { document: "file:///documents" },
  File: class {
    uri: string;
    exists: boolean;
    constructor(...parts: string[]) {
      this.uri = parts.join("/");
      this.exists = !this.uri.includes("gone");
    }
  },
}));
const mockMutation = jest.fn();
const mockUpload = jest.fn();
const mockDownload = jest.fn();
const mockRemove = jest.fn();
jest.mock("@/lib/convex-client", () => ({
  convex: { mutation: (...args: unknown[]) => mockMutation(...args) },
}));
jest.mock("./photo-transfer", () => ({
  uploadCollectionPhoto: (...args: unknown[]) => mockUpload(...args),
  downloadCollectionPhoto: (...args: unknown[]) => mockDownload(...args),
  removePhotoFile: (path: string) => mockRemove(path),
}));

const owner = "device:test-installation";
const context = {
  scope: "device:scope",
  deviceId: "device" as Id<"devices">,
  accountId: null,
  owner,
};
const photo = (localId: string, fields: Partial<typeof artworkPhotos.$inferInsert> = {}) => ({
  owner,
  localId,
  savedLocalId: "work",
  kind: "full" as const,
  capturedAt: 1,
  syncedAt: 1,
  ...fields,
});

beforeEach(async () => {
  for (const table of [artworkPhotos, artworkEncounters, savedWorks, settings, visits]) {
    db.delete(table).run();
  }
  jest.clearAllMocks();
  mockUpload.mockReset().mockResolvedValue({ storageId: "uploaded", photoUpdatedAt: 0 });
  mockMutation.mockResolvedValue({
    photos: [],
    encounters: [],
    saves: [],
    visits: [],
    checkpoint: 0,
    hasMore: false,
  });
  await insertSavedWork({
    localId: "work",
    title: "Lilies",
    artist: "Monet",
    savedAt: 1,
    syncedAt: 1,
  });
});

it("keeps syncing every other artwork while one is over its limit, and sends its refused rows again next time", async () => {
  await insertSavedWork({ localId: "other", title: "Other", artist: "", savedAt: 1, syncedAt: 1 });
  db.insert(visits)
    .values({
      owner,
      localId: "visit",
      venueId: "museum" as Id<"museums">,
      venueName: "Museum",
      visitedOn: "2026-09-01",
      timeZone: "UTC",
      syncedAt: 1,
    })
    .run();
  // More refused photos than one batch carries.
  const refused = Array.from({ length: 30 }, (_, index) =>
    photo(`full-${index}`, { path: "full.jpg", syncedAt: null }),
  );
  db.insert(artworkPhotos)
    .values([...refused, photo("other-photo", { savedLocalId: "other", path: "other.jpg", syncedAt: null })])
    .run();
  db.insert(artworkEncounters)
    .values(["work", "other"].map((savedLocalId) => ({ owner, savedLocalId, visitLocalId: "visit" })))
    .run();
  mockMutation.mockImplementation(async (_sync, { photos, encounters }: ReturnType<typeof pendingAlbum>) => {
    const full = {
      photos: photos.filter((row) => row.savedLocalId === "work"),
      encounters: encounters.filter((row) => row.savedLocalId === "work"),
    };
    if (full.photos.length + full.encounters.length > 0) {
      throw new ConvexError({
        code: "album_full",
        photos: full.photos.map((row) => row.localId),
        encounters: full.encounters.map(({ savedLocalId, visitLocalId }) => ({ savedLocalId, visitLocalId })),
      });
    }
    const remote = { ...photo("other-phone", { storageId: "cloud" }), updatedAt: 1, changeVersion: 1 };
    return { photos: [remote], encounters: [], saves: [], visits: [], checkpoint: 7, hasMore: false };
  });

  const onRows = jest.fn();
  await expect(syncArtworkAlbums(context, "token", () => true, onRows)).rejects.toMatchObject({
    data: { code: "album_full" },
  });

  expect(findArtworkPhoto("other-photo")).toMatchObject({ storageId: "uploaded" });
  expect(mockUpload).toHaveBeenCalledTimes(1);
  expect(onRows).toHaveBeenCalledTimes(1);
  expect(db.select().from(settings).all()).toEqual([{ key: `albumSync:${owner}`, value: "7" }]);
  expect(pendingAlbum(owner).encounters).toEqual([expect.objectContaining({ savedLocalId: "work" })]);

  mockMutation.mockResolvedValue({ photos: [], encounters: [], saves: [], visits: [], checkpoint: 8, hasMore: false });
  await syncArtworkAlbums(context, "token", () => true);

  expect(pendingAlbum(owner)).toEqual({ photos: [], encounters: [] });
  expect(mockUpload).toHaveBeenCalledTimes(31);
});

it("reaches healthy album photos beyond a full batch of failures on every retry", async () => {
  db.insert(artworkPhotos)
    .values(Array.from({ length: 21 }, (_, index) => photo(String(index).padStart(2, "0"), { path: `${index}.jpg` })))
    .run();
  mockUpload.mockImplementation(async (_token, _scope, _saveId, _kind, path) => {
    if (path !== "20.jpg") throw new Error("missing image");
    return { storageId: "uploaded", photoUpdatedAt: 0 };
  });

  await expect(syncArtworkAlbums(context, "token", () => true)).rejects.toThrow("missing image");
  await expect(syncArtworkAlbums(context, "token", () => true)).rejects.toThrow("missing image");

  expect(
    selectArtworkPhotos("work")
      .all()
      .find((row) => row.localId === "20"),
  ).toMatchObject({
    storageId: "uploaded",
  });
  expect(mockUpload.mock.calls.filter(([, , , , path]) => path === "20.jpg")).toHaveLength(1);
});

it.each(["Network request failed", "Photo upload failed with HTTP 429"])(
  "stops the album sweep after %s before attempting the remaining backlog",
  async (message) => {
    db.insert(artworkPhotos)
      .values(Array.from({ length: 21 }, (_, index) => photo(String(index).padStart(2, "0"), { path: `${index}.jpg` })))
      .run();
    mockUpload.mockRejectedValue(new Error(message));

    await expect(syncArtworkAlbums(context, "token", () => true)).rejects.toThrow(message);

    expect(mockUpload).toHaveBeenCalledTimes(1);
    expect(findArtworkPhoto("20")).toMatchObject({ storageId: null });
  },
);

it("writes nothing when the account changes while an album page waits its turn", async () => {
  let active = true;
  const page = { photos: [], encounters: [], saves: [], visits: [], checkpoint: 1, hasMore: true };
  const remotePhoto = { localId: "late", savedLocalId: "work", kind: "full", capturedAt: 1, updatedAt: 1 };
  const remoteVisit = {
    _id: "remote-visit",
    localId: "00000000-0000-4000-8000-000000000001",
    venueId: "museum",
    venueName: "Museum",
    visibility: "public",
    visitedOn: "2024-02-29",
    timeZone: "UTC",
    updatedAt: 1,
    updatedBy: "device",
  };
  mockMutation.mockResolvedValueOnce(page).mockImplementationOnce(async () => {
    setTimeout(() => (active = false), 0);
    return { ...page, visits: [remoteVisit], photos: [remotePhoto], checkpoint: 2, hasMore: false };
  });
  await syncArtworkAlbums(context, "token", () => active);
  expect(mockMutation).toHaveBeenCalledTimes(2);
  expect(db.select().from(visits).all()).toEqual([]);
  expect(findArtworkPhoto("late")).toBeUndefined();
  expect(db.select().from(settings).get()?.value).toBe("1");
});

it("removes the files of deleted album photos unless a live row still uses them", async () => {
  await insertSavedWork({
    localId: "kept",
    title: "Kept",
    artist: "",
    savedAt: 1,
    syncedAt: 1,
    photoPath: "artwork-photos/seed.jpg",
  });
  db.insert(artworkPhotos)
    .values([
      photo("orphan", { path: "artwork-photos/orphan.jpg", deletedAt: 5 }),
      photo("seed", { path: "artwork-photos/seed.jpg", deletedAt: 5 }),
      photo("live", {
        path: "artwork-photos/live.jpg",
        storageId: "cloud" as string,
      }),
    ])
    .run();
  await syncArtworkAlbums(context, "token", () => true);
  expect(mockRemove.mock.calls).toEqual([["artwork-photos/orphan.jpg"]]);
  const paths = db.select({ localId: artworkPhotos.localId, path: artworkPhotos.path }).from(artworkPhotos).all();
  expect(paths).toEqual(
    expect.arrayContaining([
      { localId: "orphan", path: null },
      { localId: "seed", path: null },
      { localId: "live", path: "artwork-photos/live.jpg" },
    ]),
  );
});

it("announces each page of stored rows, but not an empty one, which says nothing about progress", async () => {
  const page = (checkpoint: number, rows: Record<string, unknown[]>) => ({
    photos: [],
    encounters: [],
    saves: [],
    visits: [],
    checkpoint,
    hasMore: true,
    ...rows,
  });
  const change = { updatedAt: 1, changeVersion: 1 };
  mockMutation
    .mockResolvedValueOnce(page(1, { photos: [{ ...photo("first", { storageId: "cloud" }), ...change }] }))
    .mockResolvedValueOnce(page(2, { encounters: [{ savedLocalId: "work", visitLocalId: "visit", ...change }] }));
  const stored: number[] = [];
  const onRows = () =>
    stored.push(db.select().from(artworkPhotos).all().length + db.select().from(artworkEncounters).all().length);
  await syncArtworkAlbums(context, "token", () => true, onRows);
  expect(mockMutation).toHaveBeenCalledTimes(3);
  expect(stored).toEqual([1, 2]);
});

it.each(["signs out", "deletes the photo"])(
  "discards a vanished photo downloaded again when the person %s meanwhile",
  async (change) => {
    let active = true;
    db.insert(artworkPhotos)
      .values(photo("remote", { path: "gone.jpg", storageId: "cloud" }))
      .run();
    mockDownload.mockImplementationOnce(async () => {
      if (change === "signs out") active = false;
      else editArtworkPhoto("remote", { deletedAt: 2 });
      return "collection-photos/again.jpg";
    });
    await syncArtworkAlbums(context, "token", () => active);
    expect(mockRemove).toHaveBeenCalledWith("collection-photos/again.jpg");
    expect(findArtworkPhoto("remote")?.path).not.toBe("collection-photos/again.jpg");
  },
);

it("does not acknowledge an upload completed after the account changes", async () => {
  let active = true;
  db.insert(artworkPhotos)
    .values(photo("local", { path: "original.jpg" }))
    .run();
  mockUpload.mockImplementationOnce(async () => {
    active = false;
    return { storageId: "cloud", photoUpdatedAt: 0 };
  });

  await syncArtworkAlbums(context, "token", () => active);

  expect(findArtworkPhoto("local")).toMatchObject({ path: "original.jpg", storageId: null });
});

it("reports an album transfer failure before a later offline error while preserving the batch retry", async () => {
  db.insert(artworkPhotos)
    .values([photo("first", { path: "first.jpg" }), photo("second", { path: "second.jpg" })])
    .run();
  const corrupt = new Error("Album decoder could not read the saved image");
  const offline = new Error("Network request failed");
  mockUpload.mockRejectedValueOnce(corrupt).mockRejectedValueOnce(offline);
  await expect(syncArtworkAlbums(context, "token", () => true)).rejects.toBe(offline);
  expect(mockUpload).toHaveBeenCalledTimes(2);
  expect(Sentry.captureException).toHaveBeenCalledTimes(1);
  expect(Sentry.captureException).toHaveBeenCalledWith(
    expect.objectContaining({ message: corrupt.message }),
    expect.objectContaining({
      tags: { operation: "sync.photos" },
      contexts: { operation: { kind: "album", direction: "upload" } },
    }),
  );
  expect(
    selectArtworkPhotos("work")
      .all()
      .every((row) => row.storageId === null),
  ).toBe(true);
});
