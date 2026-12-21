import { fireEvent, render, screen } from "@testing-library/react-native";
import { ConvexError } from "convex/values";

import { Gallery } from "@/constants/theme";
import { insertSavedWork } from "@/db/repos/saved-works";

import { WallDisplayScreen } from "./wall-display-screen";

let mockWall: Partial<ReturnType<typeof import("@/lib/wall/use-collection-wall").useCollectionWall>> = {
  pieces: [],
  signedIn: true,
};
jest.mock("@/lib/wall/use-collection-wall", () => ({
  useCollectionWall: () => mockWall,
}));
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
});
beforeEach(() => {
  jest.clearAllMocks();
});

it.each([
  ["Carved Leaf", "carved-leaf"],
  ["Aged Silver", "aged-silver"],
  ["Satin Silver & Linen", "satin-silver-linen"],
])("saves %s for the hung placement", async (name, frame) => {
  const setLayoutDraft = jest.fn();
  const publishLayout = jest.fn().mockResolvedValue(undefined);
  mockWall = {
    signedIn: true,
    pieces: [],
    draft: {
      color: "#FCFCF9",
      items: [{ placementId: "p", saveLocalId: "lilies", layout }],
    },
    repository: { setLayoutDraft, publishLayout } as never,
    setError: jest.fn(),
  };
  await render(<WallDisplayScreen savedId="lilies" />);
  await fireEvent.press(await screen.findByRole("button", { name }));
  expect(setLayoutDraft).toHaveBeenCalledWith(
    expect.objectContaining({
      items: [
        expect.objectContaining({
          placementId: "p",
          layout: expect.objectContaining({ frame }),
        }),
      ],
    }),
  );
  expect(publishLayout).toHaveBeenCalledTimes(1);
});

it("previews the selected artwork and offers the approved frames without preset sizes", async () => {
  mockWall = {
    signedIn: true,
    pieces: [
      {
        localId: "p",
        layout,
        cropPath: "crops/lilies.jpg",
        artwork: {
          title: "Water Lilies",
          artist: "Claude Monet",
          media: { kind: "placeholder", width: 1, height: 1 },
        },
      },
    ],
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
  for (const name of [
    "S",
    "M",
    "L",
    "No frame",
    "Rococo",
    "Gilt",
    "Oak",
    "Walnut",
    "Black",
    "Mat",
    "Baroque Gold",
    "Acanthus",
  ]) {
    expect(screen.queryByRole("button", { name })).toBeNull();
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
    pieces: [],
    draft,
    layoutDraft: draft,
    repository: {
      setLayoutDraft: jest.fn(),
      publishLayout: jest.fn().mockRejectedValue(cause),
      discardDrafts,
    } as never,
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
