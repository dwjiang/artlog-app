import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import { ConvexError } from "convex/values";
import { Dimensions, Image } from "react-native";

import { Gallery } from "@/constants/theme";
import { addArtworkPhoto } from "@/db/repos/artwork-album.testing";
import { insertSavedWork } from "@/db/repos/saved-works";
import { getSetting, setSetting } from "@/db/repos/settings";
import { captureOwner, getLocalOwner, switchOwner } from "@/lib/account/owner-store";
import { dismissToast, useToast } from "@/lib/ui/toast";
import type { WallDraft } from "@/lib/wall/wall-layout";
import { wallPieceBounds, type WallPiece } from "@/shared/wall/arrangement";
import { WALL_LABEL_GAP } from "@/shared/wall/spacing";

import { WallDisplayScreen } from "./wall-display-screen";

type CollectionWallHook = typeof import("@/lib/wall/use-collection-wall");
// Unset, the screen reads and saves the wall stored on this iPhone.
let mockWall: Partial<ReturnType<CollectionWallHook["useCollectionWall"]>> | undefined;
jest.mock("@/lib/wall/use-collection-wall", () => ({
  useCollectionWall: (...args: Parameters<CollectionWallHook["useCollectionWall"]>) =>
    mockWall ?? jest.requireActual<CollectionWallHook>("@/lib/wall/use-collection-wall").useCollectionWall(...args),
}));
jest.mock("@convex-dev/auth/react", () => ({ useAuthToken: () => null }));
jest.mock("@/lib/account/collection-sync", () => ({ flushCollectionMedia: async () => {} }));
jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("@/lib/files/photos", () => ({
  captureFileUri: (path: string) => `file:///documents/${path}`,
}));
jest.mock("./photo-visibility", () => ({ PhotoVisibility: () => null }));
const mockSetOptions = jest.fn();
const mockDismissTo = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ back: jest.fn(), dismissTo: mockDismissTo }),
  useNavigation: () => ({ setOptions: mockSetOptions }),
}));
jest.mock("expo-router/react-navigation", () => ({ useHeaderHeight: () => 116 }));

const layout = {
  x: 0.05,
  y: 0.06,
  width: 0.52,
  layer: 0,
  frame: "black" as const,
};
const lilies: WallPiece = {
  localId: "p",
  saveLocalId: "lilies",
  layout,
  cropPath: "crops/lilies.jpg",
  artwork: {
    title: "Water Lilies",
    artist: "Claude Monet",
    media: { kind: "placeholder", width: 1, height: 1 },
  },
};
beforeAll(async () => {
  await insertSavedWork({
    localId: "lilies",
    savedAt: 1,
    title: "Water Lilies",
    artist: "Claude Monet",
    cropPath: "crops/lilies.jpg",
    syncedAt: 1,
  });
  await insertSavedWork({
    localId: "unsynced",
    savedAt: 2,
    title: "Haystacks",
    artist: "Claude Monet",
    cropPath: "crops/haystacks.jpg",
  });
  await insertSavedWork({ localId: "album", savedAt: 3, title: "Irises", artist: "Vincent van Gogh" });
  for (const localId of ["wide", "tall"]) {
    addArtworkPhoto({ localId, savedLocalId: "album", path: `${localId}.jpg`, kind: "full", capturedAt: 3 });
  }
});
beforeEach(() => {
  jest.clearAllMocks();
});
afterEach(() => dismissToast());
const savingRepository = (methods: Record<string, jest.Mock>) => ({ setLayoutDraft: jest.fn(), ...methods }) as never;

it("saves the picked frame, moving the artwork below aside when the frame makes this one taller", async () => {
  const setLayoutDraft = jest.fn();
  const publishLayout = jest.fn().mockResolvedValue(undefined);
  const above = { ...lilies, cropAspectRatio: 2, layout: { ...layout, x: 0.1, y: 0.2, width: 0.5 } };
  const below = { ...lilies, localId: "q", saveLocalId: "unsynced", layout: { ...above.layout, y: 0.63, layer: 1 } };
  mockWall = {
    signedIn: true,
    pieces: [above, below],
    draft: {
      color: "#FCFCF9",
      items: [
        { placementId: "p", saveLocalId: "lilies", layout: above.layout },
        { placementId: "q", saveLocalId: "unsynced", layout: below.layout },
      ],
    },
    repository: savingRepository({ setLayoutDraft, publishLayout }),
    setError: jest.fn(),
  };
  await render(<WallDisplayScreen savedId="lilies" />);
  await fireEvent.press(await screen.findByRole("button", { name: "Carved Leaf" }));
  expect(setLayoutDraft).toHaveBeenCalledTimes(1);
  const { items } = setLayoutDraft.mock.calls[0][0] as WallDraft;
  expect(items).toEqual([
    expect.objectContaining({ placementId: "p", layout: { ...above.layout, frame: "carved-leaf" } }),
    expect.objectContaining({ placementId: "q", layout: { ...below.layout, y: expect.any(Number) } }),
  ]);
  expect(items[1].layout.y).toBeGreaterThan(below.layout.y);
  expect(publishLayout).toHaveBeenCalledTimes(1);
});

it("keeps a taller wall photo clear of the artwork hung below it on a signed-out wall", async () => {
  mockWall = undefined;
  const getSize = jest
    .spyOn(Image, "getSize")
    .mockImplementation(async (uri: string) =>
      uri.includes("tall") ? { width: 3, height: 4 } : { width: 3, height: 2 },
    );
  const { width } = Dimensions.get("window");
  const bottomAt = (cropAspectRatio: number) => {
    const bounds = wallPieceBounds({ ...lilies, cropAspectRatio }, width);
    return bounds.y + bounds.height;
  };
  const below = { ...layout, y: bottomAt(3 / 2) + WALL_LABEL_GAP, width: 0.24, layer: 1 };
  const stored: WallDraft = {
    color: "#FCFCF9",
    items: [
      { placementId: "a", saveLocalId: "album", photoLocalId: "wide", layout },
      { placementId: "b", saveLocalId: "unsynced", layout: below },
    ],
  };
  const key = `wall:${getLocalOwner()}`;
  await setSetting(key, JSON.stringify(stored));
  try {
    await render(<WallDisplayScreen savedId="album" />);
    await fireEvent.press(await screen.findByRole("button", { name: "Use full photo 1 on wall" }));
    const saved = async () => JSON.parse((await getSetting(key))!) as WallDraft;
    await waitFor(async () => expect((await saved()).items[0].photoLocalId).toBe("tall"));
    const { items } = await saved();
    expect(items[0].layout).toEqual(layout);
    expect(items[1]).toEqual({ ...stored.items[1], layout: { ...below, y: expect.any(Number) } });
    expect(items[1].layout.y).toBeCloseTo(bottomAt(3 / 4) + WALL_LABEL_GAP);
  } finally {
    getSize.mockRestore();
  }
});

it("drops a photo choice when another screen’s save replaces the wall while the photo is measured", async () => {
  const setLayoutDraft = jest.fn();
  const measured = Promise.withResolvers<number | undefined>();
  let snapshot = {};
  mockWall = {
    signedIn: true,
    pieces: [{ ...lilies, saveLocalId: "album" }],
    draft: { color: "#FCFCF9", items: [{ placementId: "p", saveLocalId: "album", photoLocalId: "wide", layout }] },
    measurePhoto: () => measured.promise,
    repository: savingRepository({ setLayoutDraft, getSnapshot: jest.fn(() => snapshot) }),
    setError: jest.fn(),
  };
  await render(<WallDisplayScreen savedId="album" />);
  await fireEvent.press(await screen.findByRole("button", { name: "Use full photo 1 on wall" }));
  snapshot = {};
  await act(async () => measured.resolve(3 / 4));
  expect(setLayoutDraft).not.toHaveBeenCalled();
});

it("previews the selected artwork and offers the approved frames", async () => {
  mockWall = {
    signedIn: true,
    pieces: [lilies],
    draft: {
      color: "#FCFCF9",
      items: [{ placementId: "p", saveLocalId: "lilies", layout }],
    },
    setError: jest.fn(),
  };
  await render(<WallDisplayScreen savedId="lilies" />);
  expect(
    await screen.findByRole("image", {
      name: "Water Lilies, Matte Black frame preview",
    }),
  ).toBeOnTheScreen();
  for (const name of [
    "Natural Oak",
    "Sculpted Walnut",
    "Ebonized Oak",
    "Antique Gold",
    "Carved Leaf",
    "Aged Silver",
    "Satin Silver & Linen",
    "Matte Black",
    "White Float",
    "Museum Mat",
    "Fine Scroll",
  ]) {
    expect(screen.getByRole("button", { name })).toBeOnTheScreen();
  }
  expect(screen.getByRole("header", { name: "Water Lilies" })).toBeOnTheScreen();
});

it("names the artwork in the bar only while its heading is scrolled under the bar", async () => {
  mockWall = {
    signedIn: true,
    pieces: [],
    draft: {
      color: "#FCFCF9",
      items: [{ placementId: "p", saveLocalId: "lilies", layout }],
    },
    setError: jest.fn(),
  };
  await render(<WallDisplayScreen savedId="lilies" />);
  const heading = await screen.findByRole("header", { name: "Water Lilies" });
  await fireEvent(heading, "layout", { nativeEvent: { layout: { x: 20, y: 240, width: 362, height: 40 } } });
  const scrollTo = (y: number) => fireEvent.scroll(heading, { nativeEvent: { contentOffset: { x: 0, y } } });
  await scrollTo(-116);
  await scrollTo(163);
  expect(mockSetOptions).toHaveBeenCalledWith({ title: "Water Lilies" });
  expect(mockSetOptions).not.toHaveBeenCalledWith({ headerTitleStyle: expect.anything() });
  await scrollTo(164);
  expect(mockSetOptions).toHaveBeenLastCalledWith({ headerTitleStyle: { color: Gallery.ink } });
  await scrollTo(0);
  expect(mockSetOptions).toHaveBeenLastCalledWith({ headerTitleStyle: { color: "transparent" } });
});

it("offers a way back to the wall once it loads without this artwork", async () => {
  mockWall = {
    signedIn: true,
    loading: true,
    pieces: [],
    draft: { color: "#FCFCF9", items: [] },
    setError: jest.fn(),
  };
  const view = await render(<WallDisplayScreen savedId="lilies" />);
  expect(await screen.findByLabelText("Opening your wall…")).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "View wall" })).toBeNull();
  mockWall = { ...mockWall, loading: false };
  await view.rerender(<WallDisplayScreen savedId="lilies" />);
  expect(screen.getByRole("header", { name: "Water Lilies" })).toBeOnTheScreen();
  expect(screen.getByRole("header", { name: "Not on your wall." })).toBeOnTheScreen();
  expect(screen.queryByText("Frame")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "View wall" }));
  expect(mockDismissTo).toHaveBeenCalledWith({ pathname: "/collection", params: { view: "wall" } });
});

async function failFrameSave(cause: Error) {
  const draft = {
    color: "#FCFCF9",
    items: [{ placementId: "p", saveLocalId: "lilies", layout }],
  };
  const discardDrafts = jest.fn();
  const setError = jest.fn((error: unknown) => {
    mockWall = { ...mockWall, error: error as string | undefined };
  });
  mockWall = {
    signedIn: true,
    pieces: [lilies],
    draft,
    layoutDraft: draft,
    repository: savingRepository({ publishLayout: jest.fn().mockRejectedValue(cause), discardDrafts }),
    setError,
  };
  const view = await render(<WallDisplayScreen savedId="lilies" />);
  await fireEvent.press(await screen.findByRole("button", { name: "Aged Silver" }));
  await view.rerender(<WallDisplayScreen savedId="lilies" />);
  return { discardDrafts, setError };
}

it("names a wall changed on another device and offers to discard the unsaved change", async () => {
  const { discardDrafts, setError } = await failFrameSave(new ConvexError({ code: "conflict" }));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Your wall changed on another device. Retry saving to keep your edits, or discard them to use the latest wall.",
  );
  expect(screen.getByRole("button", { name: "Retry" })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Discard unsaved change" }));
  expect(discardDrafts).toHaveBeenCalledTimes(1);
  expect(setError).toHaveBeenLastCalledWith(undefined);
});

it("offers only Retry when a frame change fails to save for another reason", async () => {
  await failFrameSave(new Error("Network request failed"));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Your wall change was not saved. Tap Retry to save these changes.",
  );
  expect(screen.getByRole("button", { name: "Retry" })).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Discard unsaved change" })).toBeNull();
});

it.each([
  ["offers Retry", new Error("Network request failed"), "Retry"],
  ["doesn’t offer to replace a newer wall", new ConvexError({ code: "conflict" }), undefined],
])("says when a frame change fails after the screen closes and %s", async (_, cause, action) => {
  let fail!: (cause: Error) => void;
  const publishLayout = jest.fn(() => new Promise<void>((_resolve, reject) => (fail = reject)));
  const draft = { color: "#FCFCF9", items: [{ placementId: "p", saveLocalId: "lilies", layout }] };
  mockWall = {
    signedIn: true,
    pieces: [lilies],
    draft,
    repository: savingRepository({ publishLayout, getSnapshot: jest.fn(() => ({ layoutDraft: draft })) }),
    setError: jest.fn(),
  };
  const toast = await renderHook(useToast);
  const view = await render(<WallDisplayScreen savedId="lilies" />);
  await fireEvent.press(await screen.findByRole("button", { name: "Aged Silver" }));
  await view.unmount();
  await act(async () => fail(cause));
  expect(toast.result.current?.message).toBe("Couldn’t save your wall change.");
  expect(toast.result.current?.action?.label).toBe(action);
  await act(async () => toast.result.current?.action?.onPress());
  expect(publishLayout).toHaveBeenCalledTimes(action ? 2 : 1);
});

it.each([
  ["same account’s session restarts, dropping the change", true, undefined, "Couldn’t save your wall change."],
  ["same account’s session restarts after the screen closes", false, undefined, "Couldn’t save your wall change."],
  ["account changes after the screen closes", false, "account:other", undefined],
])("offers no Retry when the %s", async (_, open, nextOwner, message) => {
  const { owner, scope } = captureOwner();
  switchOwner(owner, "scope");
  const setError = jest.fn();
  let fail!: (cause: Error) => void;
  const draft = { color: "#FCFCF9", items: [{ placementId: "p", saveLocalId: "lilies", layout }] };
  mockWall = {
    signedIn: true,
    pieces: [lilies],
    draft,
    repository: savingRepository({
      publishLayout: jest.fn(() => new Promise<void>((_resolve, reject) => (fail = reject))),
      getSnapshot: jest.fn(() => ({ layoutDraft: null })),
    }),
    setError,
  };
  const toast = await renderHook(useToast);
  const view = await render(<WallDisplayScreen savedId="lilies" />);
  await fireEvent.press(await screen.findByRole("button", { name: "Aged Silver" }));
  if (!open) await view.unmount();
  try {
    await act(async () => {
      switchOwner(nextOwner ?? owner);
      fail(new Error("Wall request cancelled"));
    });
    expect(setError).not.toHaveBeenCalledWith(expect.any(String));
    expect(toast.result.current?.message).toBe(message);
    expect(toast.result.current?.action).toBeUndefined();
  } finally {
    switchOwner(owner, scope);
  }
});
