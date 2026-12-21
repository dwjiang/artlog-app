import { act, renderHook } from "@testing-library/react-native";

import { db } from "@/db/client";
import { insertSavedWork } from "@/db/repos/saved-works";
import { artworkPhotos } from "@/db/schema";
import { switchOwner } from "@/lib/account/owner-store";

import { useVisitSharing } from "./use-visit-sharing";
import type { ShareState } from "./visit-sharing-transport";

const mockGetState = jest.fn();
const mockPublish = jest.fn();
const mockFlush = jest.fn().mockResolvedValue(undefined);
jest.mock("@convex-dev/auth/react", () => ({ useAuthToken: () => "token" }));
jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("expo-file-system", () => ({
  Paths: { document: "file:///documents" },
  File: class {
    get exists() {
      return false;
    }
  },
}));
jest.mock("@/lib/account/collection-sync", () => ({
  flushCollectionMedia: (media: unknown) => mockFlush(media),
}));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn(), addBreadcrumb: jest.fn() }));
jest.mock("./visit-sharing-transport", () => ({
  createVisitSharingTransport: () => ({
    getState: (...args: unknown[]) => mockGetState(...args),
    publish: (...args: unknown[]) => mockPublish(...args),
  }),
}));

const saved: ShareState = {
  audience: "public",
  status: "private",
  postId: null,
  removed: false,
  reflection: "",
  withoutReflection: false,
  saveLocalIds: [],
  revision: 0,
  companions: [],
};
const saveLocalIds = ["kept-work", "lost-work"];

it("holds a post for its previewed crop and lets the owner retry after the upload fails", async () => {
  switchOwner("account:a", "account:a:1");
  const ids = ["framed"];
  mockGetState.mockResolvedValue(saved);
  mockPublish.mockResolvedValue({ ...saved, status: "active", postId: "post", revision: 1 });
  const view = await renderHook(() => useVisitSharing("visit", ids));
  await act(async () => {
    await view.result.current.controller.load();
  });
  mockFlush.mockRejectedValueOnce(new Error("Crop upload failed"));
  await act(async () => {
    expect(await view.result.current.controller.publish("", ids)).toBe("failed");
  });
  expect(mockFlush).toHaveBeenLastCalledWith(expect.objectContaining({ cropSaveLocalIds: ids }));
  expect(mockPublish).not.toHaveBeenCalled();
  await act(async () => {
    expect(await view.result.current.controller.publish("", ids)).toBe("published");
  });
  expect(mockPublish).toHaveBeenCalledTimes(1);
});

it("posts a visit without the photos that can never reach the server", async () => {
  switchOwner("account:a", "account:a:1");
  for (const localId of saveLocalIds) {
    await insertSavedWork({ localId, title: localId, artist: "", savedAt: 1, syncedAt: 2 }, "account:a");
  }
  const photo = { owner: "account:a", kind: "detail" as const, capturedAt: 1, visitLocalId: "visit", syncedAt: 3 };
  db.insert(artworkPhotos)
    .values([
      { ...photo, savedLocalId: "kept-work", localId: "kept-stored", storageId: "stored" },
      { ...photo, savedLocalId: "kept-work", localId: "kept-file-gone", path: "kept-file-gone.jpg" },
      { ...photo, savedLocalId: "lost-work", localId: "lost-file-gone", path: "lost-file-gone.jpg" },
    ])
    .run();
  mockGetState.mockResolvedValue(saved);
  mockPublish.mockResolvedValue({ ...saved, status: "active", postId: "post", revision: 1 });
  const view = await renderHook(() => useVisitSharing("visit", saveLocalIds));
  await act(async () => {
    await view.result.current.controller.load();
  });
  await act(async () => {
    expect(await view.result.current.controller.publish()).toBe("published");
  });
  expect(mockPublish).toHaveBeenCalledWith(
    expect.objectContaining({
      saveLocalIds,
      photoSelections: [{ saveLocalId: "kept-work", photoLocalIds: ["kept-stored"] }],
    }),
    expect.anything(),
  );
  await view.unmount();
});
