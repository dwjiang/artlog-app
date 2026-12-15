import { getFunctionName } from "convex/server";

import { applyAlbum } from "@/db/repos/artwork-album";
import { upsertFromRemote } from "@/db/repos/saved-works";
import { flushCollectionMedia } from "@/lib/account/collection-sync";
import { switchOwner } from "@/lib/account/owner-store";
import { requestCollectionSync } from "@/lib/account/sync-events";
import { reportError } from "@/lib/observability";

import { mergeSavedWorks } from "./merge-artworks";

jest.mock("@/lib/account/collection-sync", () => ({ flushCollectionMedia: jest.fn() }));
jest.mock("@/lib/account/sync-events", () => ({ requestCollectionSync: jest.fn() }));
jest.mock("@/db/repos/artwork-album", () => ({ applyAlbum: jest.fn() }));
jest.mock("@/db/repos/saved-works", () => ({ upsertFromRemote: jest.fn() }));
jest.mock("@/lib/files/unreferenced-photos", () => ({ removeUnreferencedPhotos: jest.fn() }));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));
const mockMutation = jest.fn();
jest.mock("@/lib/convex-client", () => ({
  convex: { mutation: (...args: unknown[]) => mockMutation(...args) },
}));

const owner = "account:mine";
const merged = { saves: [{ localId: "duplicate" }, { localId: "original" }], photos: [], encounters: [] };
beforeEach(() => {
  jest.resetAllMocks();
  switchOwner(owner, "scope");
  mockMutation.mockResolvedValue(merged);
  jest.mocked(upsertFromRemote).mockResolvedValue([]);
});

it("merges on the server first, then applies the combined artwork on this phone", async () => {
  await expect(mergeSavedWorks("duplicate", "original")).resolves.toEqual({ kind: "merged" });
  expect(flushCollectionMedia).toHaveBeenCalledWith({ saveLocalIds: ["duplicate", "original"] });
  expect(getFunctionName(mockMutation.mock.calls[0][0])).toBe("artworkAlbums:merge");
  expect(mockMutation.mock.calls[0][1]).toEqual({
    scope: "scope",
    sourceLocalId: "duplicate",
    targetLocalId: "original",
  });
  expect(upsertFromRemote).toHaveBeenCalledWith(merged.saves, owner);
  expect(applyAlbum).toHaveBeenCalledWith([], [], owner);
  expect(requestCollectionSync).not.toHaveBeenCalled();
});

it("syncs this phone when it cannot apply a merge the server already committed", async () => {
  const failure = new Error("disk I/O error");
  jest.mocked(upsertFromRemote).mockRejectedValue(failure);
  await expect(mergeSavedWorks("duplicate", "original")).resolves.toEqual({ kind: "failed", step: "apply" });
  expect(reportError).toHaveBeenCalledWith(failure, "collection.artwork.merge", { data: { step: "apply" } });
  expect(requestCollectionSync).toHaveBeenCalledTimes(1);
});

it("reports the failed step without a sync when the server merge never committed", async () => {
  jest.mocked(flushCollectionMedia).mockRejectedValueOnce(new Error("upload failed"));
  await expect(mergeSavedWorks("duplicate", "original")).resolves.toEqual({ kind: "failed", step: "flush_media" });
  expect(mockMutation).not.toHaveBeenCalled();
  mockMutation.mockRejectedValueOnce(new Error("album_full"));
  await expect(mergeSavedWorks("duplicate", "original")).resolves.toEqual({ kind: "failed", step: "merge" });
  expect(upsertFromRemote).not.toHaveBeenCalled();
  expect(requestCollectionSync).not.toHaveBeenCalled();
});

it("needs a connection and leaves another account's phone state alone", async () => {
  switchOwner(owner);
  await expect(mergeSavedWorks("duplicate", "original")).resolves.toEqual({ kind: "offline" });
  expect(flushCollectionMedia).not.toHaveBeenCalled();
  switchOwner(owner, "scope");
  mockMutation.mockImplementation(async () => {
    switchOwner("account:other", "other-scope");
    return merged;
  });
  await expect(mergeSavedWorks("duplicate", "original")).resolves.toEqual({ kind: "superseded" });
  expect(upsertFromRemote).not.toHaveBeenCalled();
});
