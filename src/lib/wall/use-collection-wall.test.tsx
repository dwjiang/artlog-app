import { renderHook } from "@testing-library/react-native";

import type { SavedWork } from "@/db/schema";
import { startingFrame } from "@/shared/wall/starting-frame";

import { useCollectionWall } from "./use-collection-wall";
import type { WallDraft } from "./wall-layout";

let mockOwner = "device:a";
let mockDraft: WallDraft | null = null;
jest.mock("@convex-dev/auth/react", () => ({ useAuthToken: () => null }));
jest.mock("drizzle-orm/expo-sqlite", () => ({ useLiveQuery: () => ({ data: [] }) }));
jest.mock("@/db/repos/artwork-album", () => ({ selectAllArtworkPhotos: jest.fn() }));
jest.mock("@/lib/files/photos", () => ({ captureFileUri: (path: string) => path }));
jest.mock("@/lib/account/owner-store", () => ({
  captureOwner: jest.fn(),
  useLocalOwner: () => mockOwner,
  useOwnerGeneration: () => 1,
  useServerScope: () => undefined,
}));
jest.mock("./claimed-wall", () => ({ publishClaimedWall: jest.fn() }));
const mockRepository = { refresh: async () => {} };
jest.mock("./use-wall-repository", () => ({
  useWallRepository: () => ({ acknowledged: null, layoutDraft: mockDraft, pending: false, repository: mockRepository }),
}));

const work = { owner: "device:a", localId: "lilies", savedAt: Date.UTC(2026, 11, 20) } as SavedWork;
const hung: WallDraft = {
  color: "#CDD0CA",
  items: [
    { placementId: "p", saveLocalId: "lilies", layout: { x: 0, y: 0, width: 0.4, layer: 0, frame: "carved-leaf" } },
  ],
};
const frameNow = async () => (await renderHook(() => useCollectionWall([work]))).result.current.frameOf(work);

it("shows an artwork in its wall's frame, and in its scan's once it is taken down", async () => {
  mockDraft = hung;
  expect(await frameNow()).toBe("carved-leaf");
  mockDraft = { ...hung, items: [] };
  expect(await frameNow()).toBe(startingFrame(work.savedAt));
});

it("shows the frame picked for an artwork while it isn't on the wall", async () => {
  const picked = { ...work, frame: "mat" } as SavedWork;
  const frameOf = async () => (await renderHook(() => useCollectionWall([picked]))).result.current.frameOf(picked);
  mockDraft = hung;
  expect(await frameOf()).toBe("carved-leaf");
  mockDraft = { ...hung, items: [] };
  expect(await frameOf()).toBe("mat");
});

it("uses the lowest layer for a work hung twice, including while the wall reloads", async () => {
  const first = hung.items[0];
  const second = { ...first, placementId: "other", layout: { ...first.layout, layer: 1, frame: "oak" as const } };
  for (const items of [
    [first, second],
    [second, first],
  ]) {
    mockDraft = { ...hung, items };
    expect(await frameNow()).toBe("carved-leaf");
    mockDraft = null;
    expect(await frameNow()).toBe("carved-leaf");
  }
});

it("keeps the frame last read for this owner while another screen reads the wall again", async () => {
  mockDraft = hung;
  await frameNow();
  mockDraft = null;
  expect(await frameNow()).toBe("carved-leaf");
  mockOwner = "device:b";
  expect(await frameNow()).toBe(startingFrame(work.savedAt));
});
