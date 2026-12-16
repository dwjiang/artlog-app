import { act, renderHook } from "@testing-library/react-native";
import { StrictMode } from "react";

import { db } from "@/db/client";
import { insertSavedWork } from "@/db/repos/saved-works";
import { artworkPhotos } from "@/db/schema";
import { switchOwner } from "@/lib/account/owner-store";

import { useWallRepository } from "./use-wall-repository";

let mockToken = "token-a";
const mockGetMine = jest.fn();
const mockSetLayout = jest.fn();
jest.mock("@convex-dev/auth/react", () => ({ useAuthToken: () => mockToken }));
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
jest.mock("@/lib/account/collection-sync", () => ({ flushCollectionMedia: async () => {} }));
jest.mock("expo-network", () => ({
  getNetworkStateAsync: async () => ({
    isConnected: true,
    isInternetReachable: true,
  }),
}));
jest.mock("./wall-transport", () => ({
  createWallTransport: () => ({
    getMine: (...args: unknown[]) => mockGetMine(...args),
    setLayout: (...args: unknown[]) => mockSetLayout(...args),
  }),
}));

it("survives React effect replay, preserves drafts on token refresh, and clears on account changes", async () => {
  switchOwner("account:a", "account:a:1");
  mockGetMine.mockResolvedValue({
    scope: "account:a:1",
    profileId: "profile-a",
    revision: 1,
    color: "#45524B",
    items: [],
  });
  const view = await renderHook(useWallRepository, {
    wrapper: ({ children }) => <StrictMode>{children}</StrictMode>,
  });
  await act(async () => {
    await view.result.current.repository.refresh();
  });
  await act(() => {
    view.result.current.repository.setLayoutDraft({
      color: "#123456",
      items: [],
    });
  });
  mockToken = "token-refreshed";
  await view.rerender({});
  expect(view.result.current.layoutDraft?.color).toBe("#123456");
  await act(async () => {
    await view.result.current.repository.refresh();
  });
  expect(mockGetMine.mock.calls.at(-1)?.[0].token).toBe("token-refreshed");
  await act(() => {
    switchOwner("account:b", "account:b:1");
  });
  expect(view.result.current.acknowledged).toBeNull();
  expect(view.result.current.layoutDraft).toBeNull();
  await view.unmount();
});

it("hangs a piece's crop when its photo can never reach the server", async () => {
  switchOwner("account:a", "account:a:1");
  await insertSavedWork({ localId: "work", title: "Lilies", artist: "Monet", savedAt: 1, syncedAt: 2 }, "account:a");
  db.insert(artworkPhotos)
    .values({
      owner: "account:a",
      localId: "file-gone",
      savedLocalId: "work",
      kind: "detail",
      capturedAt: 1,
      path: "file-gone.jpg",
      syncedAt: 3,
    })
    .run();
  const wall = { scope: "account:a:1", profileId: "profile-a", revision: 1, color: "#45524B", items: [] };
  mockGetMine.mockResolvedValue(wall);
  mockSetLayout.mockResolvedValue({ ...wall, revision: 2 });
  const view = await renderHook(useWallRepository);
  await act(async () => {
    await view.result.current.repository.refresh();
  });
  const layout = { x: 0, y: 0, width: 0.5, layer: 0, frame: "black" as const };
  await act(() => {
    view.result.current.repository.setLayoutDraft({
      color: "#45524B",
      items: [{ placementId: "piece", saveLocalId: "work", photoLocalId: "file-gone", layout }],
    });
  });
  await act(async () => {
    await view.result.current.repository.publishLayout();
  });
  expect(mockSetLayout).toHaveBeenCalledWith(
    expect.objectContaining({
      items: [{ placementId: "piece", saveLocalId: "work", photoLocalId: undefined, layout }],
    }),
    expect.anything(),
  );
  await view.unmount();
});
