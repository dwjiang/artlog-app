import * as Sentry from "@sentry/react-native";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react-native";
import { ConvexError } from "convex/values";
import type { ReactNode } from "react";
import { Image, ScrollView, StyleSheet, Text, type ScrollViewInstance } from "react-native";

import { lastRefreshControl } from "@/components/pull-to-refresh.testing";
import { scrollViewHolding } from "@/components/scroll-view.testing";
import { editArtworkPhoto } from "@/db/repos/artwork-album";
import { addArtworkPhoto } from "@/db/repos/artwork-album.testing";
import { insertSavedWork, getSavedWork, replaceSavedCrop } from "@/db/repos/saved-works";
import { getSetting, setSetting } from "@/db/repos/settings";
import type { SavedWork } from "@/db/schema";
import { switchOwner } from "@/lib/account/owner-store";
import { scheduleRemoval, undoRemoval, useRemovedWorkIds } from "@/lib/collection/pending-removals";
import { useToastLift } from "@/lib/ui/toast";
import { createLocalWallRepository } from "@/lib/wall/local-wall-repository";
import { useCollectionWall } from "@/lib/wall/use-collection-wall";
import type { OwnerWall, WallTransport } from "@/lib/wall/wall-transport";
import { LIMITS } from "@/shared/journal/limits";
import { wallAspect, type WallArrangement, type WallPiece } from "@/shared/wall/arrangement";
import { startingFrame } from "@/shared/wall/starting-frame";

import { CollectionScreen } from "./collection-screen";
import { CollectionWall } from "./collection-wall";

let mockCollectionError: Error | undefined;
jest.mock("@/lib/collection/use-collection-data", () => ({
  useCollectionData: () => ({
    owner: "account:a",
    works: [],
    visits: [],
    hiddenIds: [],
    loading: false,
    error: mockCollectionError,
  }),
}));
jest.mock("./collection-header", () => ({ CollectionHeader: () => null }));
jest.mock("@/components/visits/collection-visits", () => ({ CollectionVisits: () => null }));

const mockRandomUUID = jest.fn((): string => jest.requireActual("node:crypto").randomUUID());
jest.mock("expo-crypto", () => ({ randomUUID: () => mockRandomUUID() }));
jest.mock("@/db/client");
jest.mock("@/lib/account/collection-sync", () => ({
  flushCollectionMedia: async () => {},
}));
const mockPush = jest.fn();
let mockToken: string | null = "token";
const mockTransport = {
  getMine: jest.fn(),
  setLayout: jest.fn(),
} satisfies WallTransport;
jest.mock("@convex-dev/auth/react", () => ({ useAuthToken: () => mockToken }));
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: jest.requireActual("react-native").View,
  SafeAreaView: jest.requireActual("react-native").View,
  useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }),
  useSafeAreaFrame: () => ({ x: 0, y: 0, width: 750, height: 1334 }),
}));
jest.mock("expo-network", () => ({
  useNetworkState: () => ({ isInternetReachable: true }),
  getNetworkStateAsync: async () => ({
    isConnected: true,
    isInternetReachable: true,
  }),
}));
jest.mock("@/lib/wall/wall-transport", () => ({
  createWallTransport: () => mockTransport,
}));
let mockProfileId: string | null;
jest.mock("@/lib/social/use-social-query", () => ({
  useSocialQuery: (_query: unknown, args: object | "skip") => ({
    data: args === "skip" ? undefined : { profileId: mockProfileId },
  }),
}));
jest.mock("@/lib/files/photos");
jest.mock("./wall-gallery", () => {
  const { View, Pressable, Text } = jest.requireActual("react-native");
  return {
    WallGallery: ({
      pieces,
      onSelect,
      onArrange,
      onDeselect,
      selectedId,
      editing,
      header,
      children,
    }: {
      pieces: WallPiece[];
      onArrange: (arrangement: WallArrangement) => boolean;
      onDeselect: () => void;
      selectedId?: string;
      editing: boolean;
      onSelect: (piece: unknown) => void;
      header?: ReactNode;
      children: ReactNode;
    }) => (
      <View>
        {header}
        {editing && selectedId && (
          <Pressable accessibilityRole="button" accessibilityLabel="Deselect artwork" onPress={onDeselect} />
        )}
        {pieces.map((piece) => (
          <Pressable
            key={piece.localId}
            accessibilityRole="button"
            onPress={() => onSelect(piece)}
            onAccessibilityAction={({ nativeEvent: { actionName } }: { nativeEvent: { actionName: string } }) => {
              if (!editing) return;
              onArrange({
                [piece.localId]: {
                  ...piece.layout,
                  ...(actionName === "increment"
                    ? { width: piece.layout.width + 0.04 }
                    : { x: piece.layout.x + 0.025 }),
                },
              });
            }}
          >
            <Text>{piece.artwork.title}</Text>
          </Pressable>
        ))}
        {children}
      </View>
    ),
  };
});
let mockFocused = true;
jest.mock("expo-router/react-navigation", () => ({ useIsFocused: () => mockFocused }));
jest.mock("./wall-profile-sheet", () => {
  const { Pressable, Text, View } = jest.requireActual("react-native");
  return {
    WallProfileSheet: ({ onCreated }: { onCreated: () => void }) => (
      <View>
        <Text accessibilityRole="header">Your Public Wall</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Create Profile" onPress={onCreated} />
      </View>
    ),
  };
});
let mockFocus: (() => void) | undefined;
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual("react");
  // Runs the effect while focused, as the real hook does, and keeps it so a test can bring the screen back into focus.
  const useFocusEffect = (effect: () => void) => {
    useEffect(() => {
      mockFocus = effect;
      effect();
    }, [effect]);
  };
  return {
    router: { setParams: jest.fn() },
    useLocalSearchParams: () => ({}),
    useFocusEffect,
    useRouter: () => ({ push: mockPush, navigate: mockPush }),
  };
});

const published: OwnerWall = {
  scope: "scope-a",
  profileId: "profile-a" as never,
  revision: 3,
  color: "#CDD0CA",
  items: [
    {
      itemId: "item-a" as never,
      placementId: "save-a",
      saveLocalId: "save-a",
      layout: { x: 0.1, y: 0.2, width: 0.4, frame: "gilt", layer: 0 },
      artwork: {
        title: "The Milkmaid",
        artist: "Johannes Vermeer",
        media: { kind: "placeholder", width: 1, height: 1 },
      },
    },
  ],
};

it("surfaces a local collection load failure on the wall instead of hiding it in the artwork picker", async () => {
  const retry = jest.fn();
  await render(
    <CollectionWall
      works={[]}
      collectionError="Your collection could not load. Try again."
      onCollectionRetry={retry}
    />,
  );
  expect(screen.getByRole("alert")).toHaveTextContent("Your collection could not load. Try again.");
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(retry).toHaveBeenCalledTimes(1);
});

beforeEach(() => {
  jest.clearAllMocks();
  mockCollectionError = undefined;
  mockFocused = true;
  mockToken = "token";
  mockProfileId = published.profileId;
  switchOwner("account:a", "scope-a");
  mockTransport.getMine.mockResolvedValue(published);
  mockTransport.setLayout.mockImplementation(async (input: Parameters<WallTransport["setLayout"]>[0]) => ({
    ...published,
    ...input,
    revision: input.revision + 1,
    items: input.items.map((item) => ({
      ...published.items[0],
      ...item,
      artwork:
        item.saveLocalId === "save-b"
          ? {
              ...published.items[0].artwork,
              title: "Sunflowers",
              artist: "Vincent van Gogh",
            }
          : published.items[0].artwork,
    })),
  }));
});

async function chooseWallColor(name: string) {
  await fireEvent.press(screen.getByRole("button", { name: "Wallpaper" }));
  await fireEvent.press(screen.getByRole("button", { name }));
  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
}

async function addSunflowers() {
  await fireEvent.press(screen.getByRole("button", { name: "Add art" }));
  await fireEvent.press(await screen.findByRole("checkbox", { name: "Sunflowers" }));
  await fireEvent.press(screen.getByRole("button", { name: "Add 1 artwork to wall" }));
}

const libraryWorks = [
  {
    owner: "account:a",
    localId: "save-b",
    title: "Sunflowers",
    artist: "Vincent van Gogh",
    savedAt: 2,
    deletedAt: null,
    syncedBy: "device-a",
    cropPath: null,
  },
] as SavedWork[];

async function openWall() {
  const view = await render(<CollectionWall works={libraryWorks} onEditingChange={jest.fn()} />);
  await fireEvent(screen.getByLabelText("Collection wall"), "layout", {
    nativeEvent: { layout: { width: 393, height: 440, y: 60 } },
  });
  await screen.findByRole("button", { name: "The Milkmaid" });
  return view;
}

it("hangs the artwork when the wall was measured while loading and its bounds stay the same", async () => {
  const response = Promise.withResolvers<OwnerWall>();
  mockTransport.getMine.mockReturnValueOnce(response.promise);
  await render(<CollectionWall works={libraryWorks} />);
  await fireEvent(screen.getByLabelText("Opening your wall…"), "layout", {
    nativeEvent: { layout: { width: 393, height: 741, y: 232 } },
  });
  await act(async () => response.resolve(published));
  expect(screen.getByRole("button", { name: "The Milkmaid" })).toBeOnTheScreen();
});

it("gives signed-out owners a private wall on this iPhone without contacting the server", async () => {
  mockToken = null;
  switchOwner("device:private-wall", "guest-scope");
  await insertSavedWork(
    { localId: "guest-save", savedAt: 1, title: "Water Lilies", artist: "Claude Monet" },
    "device:private-wall",
  );
  await render(<CollectionWall works={[(await getSavedWork("guest-save"))!]} />);
  expect(await screen.findByText("Choose saved artworks for your wall.")).toBeOnTheScreen();
  // Native tab bars and their accessories contribute insets; the final action must scroll above them.
  expect(screen.root?.queryAll((node) => node.type === "RCTScrollView")[0].props.contentInsetAdjustmentBehavior).toBe(
    "automatic",
  );
  await fireEvent.press(screen.getByRole("button", { name: "Choose Artworks" }));
  await fireEvent.press(await screen.findByRole("checkbox", { name: "Water Lilies" }));
  await fireEvent.press(screen.getByRole("button", { name: "Add 1 artwork to wall" }));
  await fireEvent(await screen.findByLabelText("Collection wall"), "layout", {
    nativeEvent: { layout: { width: 393, height: 440, y: 60 } },
  });
  expect(await screen.findByRole("button", { name: "Water Lilies" })).toBeOnTheScreen();
  expect(mockTransport.getMine).not.toHaveBeenCalled();
  expect(mockTransport.setLayout).not.toHaveBeenCalled();
});

it("saves removals and additions immediately and Done only exits the editor", async () => {
  await openWall();
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await fireEvent.press(screen.getByRole("button", { name: "The Milkmaid" }));
  await fireEvent.press(screen.getByRole("button", { name: "Remove artwork from wall" }));
  expect(screen.queryByRole("button", { name: "The Milkmaid" })).toBeNull();
  await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeEnabled());
  expect(mockTransport.setLayout).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ revision: 3, items: [] }),
    expect.anything(),
  );
  await addSunflowers();
  expect(screen.getByRole("button", { name: "Sunflowers" })).toBeOnTheScreen();
  await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeEnabled());
  expect(mockTransport.setLayout).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      revision: 4,
      items: [expect.objectContaining({ saveLocalId: "save-b" })],
    }),
    expect.anything(),
  );
  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
  expect(screen.getByRole("button", { name: "Edit Wall" })).toBeOnTheScreen();
  expect(mockTransport.setLayout).toHaveBeenCalledTimes(2);
});

it("previews wallpaper on the canvas and saves one change only when Done is pressed", async () => {
  await openWall();
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await fireEvent.press(screen.getByRole("button", { name: "Wallpaper" }));
  expect(screen.getByRole("button", { name: "Sage" })).toBeSelected();
  expect(screen.getByRole("button", { name: "Plain" })).toBeSelected();
  await fireEvent.press(screen.getByRole("button", { name: "Stripe" }));
  await fireEvent.press(screen.getByRole("button", { name: "Burgundy" }));
  expect(screen.getByRole("button", { name: "Stripe" })).toBeSelected();
  expect(screen.getByRole("button", { name: "Burgundy" })).toBeSelected();
  expect(screen.getByRole("button", { name: "Sage" })).not.toBeSelected();
  expect(mockTransport.setLayout).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("button", { name: "Stripe" })).toBeNull();
  await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeEnabled());
  expect(mockTransport.setLayout).toHaveBeenCalledTimes(1);
  expect(mockTransport.setLayout).toHaveBeenCalledWith(
    expect.objectContaining({ revision: 3, color: "#6C2F2B", pattern: "stripe" }),
    expect.anything(),
  );

  await fireEvent.press(screen.getByRole("button", { name: "Wallpaper" }));
  expect(screen.getByRole("button", { name: "Stripe" })).toBeSelected();
  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
  expect(mockTransport.setLayout).toHaveBeenCalledTimes(1);
});

it("keeps the wall mounted and the artwork hidden when its Undo window expires", async () => {
  const saveLocalId = "wall-removal-expiry";
  mockTransport.getMine.mockResolvedValue({
    ...published,
    items: published.items.map((item) => ({ ...item, saveLocalId })),
  });
  function RemovalAwareWall() {
    return <CollectionWall works={[]} hiddenIds={useRemovedWorkIds("account:a")} />;
  }
  await render(<RemovalAwareWall />);
  await fireEvent(screen.getByLabelText("Collection wall"), "layout", {
    nativeEvent: { layout: { width: 393, height: 440, y: 60 } },
  });
  expect(await screen.findByRole("button", { name: "The Milkmaid" })).toBeOnTheScreen();
  const canvas = screen.getByLabelText("Collection wall");
  jest.useFakeTimers();
  try {
    await act(() =>
      scheduleRemoval({
        owner: "account:a",
        localId: saveLocalId,
        title: "The Milkmaid",
      }),
    );
    expect(screen.queryByRole("button", { name: "The Milkmaid" })).toBeNull();
    await act(() => jest.advanceTimersByTime(6000));
    expect(screen.queryByRole("button", { name: "The Milkmaid" })).toBeNull();
    expect(screen.getByLabelText("Collection wall")).toBe(canvas);
    expect(screen.queryByRole("progressbar", { name: "Opening your wall…" })).toBeNull();
    expect(mockTransport.getMine).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

async function editDuringRemoval() {
  function RemovalAwareWall() {
    return <CollectionWall works={libraryWorks} hiddenIds={useRemovedWorkIds("account:a")} />;
  }
  await render(<RemovalAwareWall />);
  await fireEvent(screen.getByLabelText("Collection wall"), "layout", {
    nativeEvent: { layout: { width: 393, height: 440, y: 60 } },
  });
  await screen.findByRole("button", { name: "The Milkmaid" });
  await act(() => scheduleRemoval({ owner: "account:a", localId: "save-a", title: "The Milkmaid" }));
  expect(screen.queryByRole("button", { name: "The Milkmaid" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
}

it("reserves an artwork's spot when another piece is added during its Undo window", async () => {
  const layout = { ...published.items[0].layout, x: 0.05, y: 0.06, width: 0.52 };
  mockTransport.getMine.mockResolvedValue({ ...published, items: [{ ...published.items[0], layout }] });
  await editDuringRemoval();
  await addSunflowers();
  await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeEnabled());
  await act(() => undoRemoval({ owner: "account:a", localId: "save-a" }));
  expect(screen.getByRole("button", { name: "The Milkmaid" })).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Sunflowers" })).toBeOnTheScreen();
  const [input] = mockTransport.setLayout.mock.calls[0] as Parameters<WallTransport["setLayout"]>;
  expect(input.items[0]).toMatchObject({ saveLocalId: "save-a", layout });
  expect(input.items[1].layout.x).toBeGreaterThanOrEqual(layout.x + layout.width);
});

it("gives a removed artwork’s place on a full wall to another only once Undo has expired", async () => {
  const items = Array.from({ length: LIMITS.wallItems }, (_, index) => ({
    ...published.items[0],
    itemId: `full-${index}` as never,
    placementId: `full-${index}`,
    saveLocalId: `full-${index}`,
    layout: { ...published.items[0].layout, y: index / 2, layer: index },
    artwork: { ...published.items[0].artwork, title: `Work ${index}` },
  }));
  mockTransport.getMine.mockResolvedValue({ ...published, items });
  function RemovalAwareWall() {
    return <CollectionWall works={libraryWorks} hiddenIds={useRemovedWorkIds("account:a")} />;
  }
  await render(<RemovalAwareWall />);
  await fireEvent(screen.getByLabelText("Collection wall"), "layout", {
    nativeEvent: { layout: { width: 393, height: 440, y: 60 } },
  });
  await screen.findByRole("button", { name: "Work 0" });
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  jest.useFakeTimers();
  try {
    await act(() => scheduleRemoval({ owner: "account:a", localId: "full-0", title: "Work 0" }));
    await fireEvent.press(screen.getByRole("button", { name: "Add art" }));
    expect(screen.getByRole("checkbox", { name: "Sunflowers" })).toBeDisabled();
    expect(screen.getByText(`Your wall holds up to ${LIMITS.wallItems} artworks.`)).toBeOnTheScreen();
    await act(() => jest.advanceTimersByTimeAsync(6000));
  } finally {
    jest.useRealTimers();
  }
  await fireEvent.press(screen.getByRole("checkbox", { name: "Sunflowers" }));
  await fireEvent.press(screen.getByRole("button", { name: "Add 1 artwork to wall" }));
  expect(await screen.findByRole("button", { name: "Sunflowers" })).toBeOnTheScreen();
  await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeEnabled());
  const [input] = mockTransport.setLayout.mock.calls[0] as Parameters<WallTransport["setLayout"]>;
  expect(input.items.map((item) => item.saveLocalId)).toEqual([
    ...items.slice(1).map((item) => item.saveLocalId),
    "save-b",
  ]);
});

it("normalizes placement layers while saving with an artwork hidden for deletion", async () => {
  const view = await openWall();
  await view.rerender(<CollectionWall works={libraryWorks} hiddenIds={["save-a"]} />);
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await addSunflowers();
  await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeEnabled());
  const [input] = mockTransport.setLayout.mock.calls[0] as Parameters<WallTransport["setLayout"]>;
  expect(input.items.map((item) => [item.saveLocalId, item.layout.layer])).toEqual([["save-b", 0]]);
});

it("reflects collection updates when opening the library again", async () => {
  const view = await openWall();
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await fireEvent.press(screen.getByRole("button", { name: "Add art" }));
  await screen.findByRole("checkbox", { name: "Sunflowers" });
  await fireEvent.press(screen.getByRole("button", { name: "Wall" }));
  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
  await view.rerender(<CollectionWall works={[{ ...libraryWorks[0], localId: "save-c", title: "Irises" }]} />);
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await fireEvent.press(screen.getByRole("button", { name: "Add art" }));
  expect(await screen.findByRole("checkbox", { name: "Irises" })).toBeOnTheScreen();
  expect(screen.queryByRole("checkbox", { name: "Sunflowers" })).toBeNull();
});

it("saves each color, frame, and placement edit using the latest acknowledged revision", async () => {
  await openWall();
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await chooseWallColor("Burgundy");
  await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeEnabled());
  await fireEvent.press(screen.getByRole("button", { name: "The Milkmaid" }));
  await fireEvent.press(screen.getByRole("button", { name: "Frame" }));
  await fireEvent.press(screen.getByRole("button", { name: "Carved Leaf" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Carved Leaf" })).toBeEnabled());
  await fireEvent.press(screen.getByRole("button", { name: "Close" }));
  await fireEvent(screen.getByRole("button", { name: "The Milkmaid" }), "accessibilityAction", {
    nativeEvent: { actionName: "moveRight" },
  });
  await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeEnabled());
  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
  await screen.findByRole("button", { name: "Edit Wall" });
  expect(mockTransport.setLayout.mock.calls.map(([input]) => input.revision)).toEqual([3, 4, 5]);
  expect(mockTransport.setLayout).toHaveBeenLastCalledWith(
    {
      scope: "scope-a",
      revision: 5,
      color: "#6C2F2B",
      items: [
        {
          placementId: "save-a",
          saveLocalId: "save-a",
          layout: { ...published.items[0].layout, x: 0.125, frame: "carved-leaf" },
        },
      ],
    },
    expect.anything(),
  );
});

it("floats toasts above the editing tools only while the wall is being edited and focused", async () => {
  const lift = await renderHook(useToastLift);
  const view = await openWall();
  const layout = (height: number) => ({ nativeEvent: { layout: { height } } });
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await fireEvent(screen.getByRole("button", { name: "Add art" }), "layout", layout(136));
  expect(lift.result.current?.height).toBe(34 + 136);

  await fireEvent.press(screen.getByRole("button", { name: "Wallpaper" }));
  await fireEvent(screen.getByRole("header", { name: "Wallpaper" }), "layout", layout(400));
  expect(lift.result.current?.height).toBe(400);

  mockFocused = false;
  await view.rerender(<CollectionWall works={libraryWorks} onEditingChange={jest.fn()} />);
  expect(lift.result.current).toBeUndefined();
  mockFocused = true;
  await view.rerender(<CollectionWall works={libraryWorks} onEditingChange={jest.fn()} />);
  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
  expect(lift.result.current).toBeUndefined();
});

it("retains a failed edit until an explicit retry saves it", async () => {
  await openWall();
  mockTransport.setLayout.mockRejectedValueOnce(new Error("Network request failed"));
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await chooseWallColor("Burgundy");
  expect(await screen.findByRole("alert")).toHaveTextContent(/Your wall change was not saved/);
  // Pinned with Done, so it shows however far down the wall the edit was.
  const wallScroll = scrollViewHolding(screen.getByLabelText("Collection wall"));
  for (const control of [screen.getByRole("alert"), screen.getByRole("button", { name: "Retry saving" })]) {
    expect(scrollViewHolding(control)).not.toBe(wallScroll);
  }
  expect(screen.getByRole("button", { name: "Done" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Add art" })).toBeDisabled();
  expect(mockTransport.setLayout).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole("button", { name: "Retry saving" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeEnabled());
  expect(mockTransport.setLayout).toHaveBeenCalledTimes(2);
  expect(mockTransport.setLayout.mock.calls[1][0]).toEqual(mockTransport.setLayout.mock.calls[0][0]);
  expect(screen.queryByRole("alert")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
  expect(await screen.findByRole("button", { name: "Edit Wall" })).toBeOnTheScreen();
});

it("holds collection recovery until an unsaved wall change is saved or discarded", async () => {
  const retry = jest.fn();
  const view = await openWall();
  await view.rerender(
    <CollectionWall
      works={libraryWorks}
      collectionError="Your collection could not load. Try again."
      onCollectionRetry={retry}
    />,
  );
  const save = Promise.withResolvers<OwnerWall>();
  mockTransport.setLayout.mockReturnValueOnce(save.promise);
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await chooseWallColor("Burgundy");
  expect(screen.getByRole("button", { name: "Try again" })).toBeDisabled();
  await act(() => save.reject(new Error("Network request failed")));
  expect(await screen.findByRole("button", { name: "Retry saving" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Try again" })).toBeDisabled();
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(retry).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Discard unsaved change" }));
  expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(retry).toHaveBeenCalledTimes(1);
});

it("preserves an uncommitted wallpaper choice when the collection read is retried", async () => {
  mockCollectionError = new Error("Local read failed");
  await render(<CollectionScreen />);
  await fireEvent.press(await screen.findByRole("button", { name: "Edit Wall" }));
  await fireEvent.press(screen.getByRole("button", { name: "Wallpaper" }));
  await fireEvent.press(screen.getByRole("button", { name: "Burgundy" }));
  expect(screen.getByRole("button", { name: "Burgundy" })).toBeSelected();
  mockCollectionError = undefined;
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(screen.getByRole("button", { name: "Burgundy" })).toBeSelected();
  expect(screen.queryByText(/Your collection could not load/)).toBeNull();
  expect(mockTransport.setLayout).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(mockTransport.setLayout).toHaveBeenCalledTimes(1));
  expect(mockTransport.setLayout).toHaveBeenCalledWith(
    expect.objectContaining({ color: "#6C2F2B" }),
    expect.anything(),
  );
});

it("discards a failed change without publishing and restores the saved wall", async () => {
  await openWall();
  mockTransport.setLayout.mockRejectedValueOnce(new Error("Network request failed"));
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await chooseWallColor("Burgundy");
  await screen.findByRole("alert");
  await fireEvent.press(screen.getByRole("button", { name: "Discard unsaved change" }));
  expect(screen.getByRole("button", { name: "Done" })).toBeEnabled();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(mockTransport.setLayout).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole("button", { name: "Wallpaper" }));
  expect(screen.getByRole("button", { name: "Sage" })).toBeSelected();
  await fireEvent.press(screen.getByRole("button", { name: "Burgundy" }));
  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(mockTransport.setLayout).toHaveBeenCalledTimes(2));
});

it("shows the conflict on retrying a save whose conflict re-read failed, then saves against the latest wall", async () => {
  await openWall();
  mockTransport.setLayout
    .mockRejectedValueOnce(new ConvexError({ code: "conflict" }))
    .mockRejectedValueOnce(new ConvexError({ code: "conflict" }));
  mockTransport.getMine
    .mockResolvedValue({ ...published, revision: 7 })
    .mockRejectedValueOnce(new Error("Network request failed"));
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await chooseWallColor("Burgundy");
  expect(await screen.findByRole("alert")).toHaveTextContent(/Your wall change was not saved/);
  await fireEvent.press(screen.getByRole("button", { name: "Retry saving" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/changed on another device/);
  await fireEvent.press(screen.getByRole("button", { name: "Retry saving" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeEnabled());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(mockTransport.setLayout).toHaveBeenLastCalledWith(
    expect.objectContaining({ revision: 7, color: "#6C2F2B" }),
    expect.anything(),
  );
});

it("opens the editor with nothing selected after showing a piece's summary", async () => {
  await openWall();
  await fireEvent.press(screen.getByRole("button", { name: "The Milkmaid" }));
  expect(screen.getByRole("header", { name: "On Your Wall" })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Close" }));
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  expect(screen.queryByRole("button", { name: "Deselect artwork" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Remove artwork from wall" })).toBeNull();
  expect(screen.getByRole("button", { name: "Add art" })).toBeOnTheScreen();
});

it("does not open the frame sheet for the next selection after its piece leaves the wall", async () => {
  const view = await openWall();
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await fireEvent.press(screen.getByRole("button", { name: "The Milkmaid" }));
  await fireEvent.press(screen.getByRole("button", { name: "Frame" }));
  expect(screen.getByRole("header", { name: "Edit Frame" })).toBeOnTheScreen();
  await view.rerender(<CollectionWall works={libraryWorks} hiddenIds={["save-a"]} onEditingChange={jest.fn()} />);
  expect(screen.queryByRole("header", { name: "Edit Frame" })).toBeNull();
  await addSunflowers();
  expect(await screen.findByRole("button", { name: "Sunflowers" })).toBeOnTheScreen();
  expect(screen.queryByRole("header", { name: "Edit Frame" })).toBeNull();
});

it("keeps a conflicted edit on the wall and saves it on retry when the latest wall could not be read", async () => {
  await openWall();
  mockTransport.setLayout.mockRejectedValueOnce(new ConvexError({ code: "conflict" }));
  mockTransport.getMine.mockRejectedValueOnce(new Error("Network request failed"));
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await chooseWallColor("Burgundy");
  expect(await screen.findByRole("alert")).toHaveTextContent(/Your wall change was not saved/);
  expect(screen.getByRole("button", { name: "The Milkmaid" })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Retry saving" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeEnabled());
  expect(mockTransport.setLayout).toHaveBeenLastCalledWith(
    expect.objectContaining({ color: "#6C2F2B" }),
    expect.anything(),
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps editor controls visible and locked during a save", async () => {
  await openWall();
  const { promise, resolve: resolveSave } = Promise.withResolvers<OwnerWall>();
  mockTransport.setLayout.mockReturnValueOnce(promise);
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await fireEvent.press(screen.getByRole("button", { name: "The Milkmaid" }));
  await fireEvent.press(screen.getByRole("button", { name: "Frame" }));
  await fireEvent.press(screen.getByRole("button", { name: "Carved Leaf" }));
  await waitFor(() => expect(mockTransport.setLayout).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("header", { name: "Edit Frame" })).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Carved Leaf" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Done", disabled: true })).toBeDisabled();
  await fireEvent.press(screen.getByRole("button", { name: "Carved Leaf" }));
  expect(mockTransport.setLayout).toHaveBeenCalledTimes(1);
  await act(async () =>
    resolveSave({
      ...published,
      revision: 4,
      items: published.items.map((item) => ({
        ...item,
        layout: { ...item.layout, frame: "carved-leaf" },
      })),
    }),
  );
  expect(screen.getByRole("button", { name: "Carved Leaf" })).toBeEnabled();
});

it("holds Edit Wall but not All Artworks until a closed page’s save lands, then edits the wall it saved", async () => {
  const save = Promise.withResolvers<OwnerWall>();
  mockTransport.setLayout.mockReturnValueOnce(save.promise);
  const closing = await renderHook(() => useCollectionWall([]));
  await waitFor(() => expect(closing.result.current.loading).toBe(false));
  await openWall();
  await act(async () => {
    closing.result.current.repository.setLayoutDraft({ color: "#6C2F2B", items: published.items });
    void closing.result.current.repository.publishLayout();
  });
  await closing.unmount();
  expect(screen.getByRole("button", { name: "Edit Wall" })).toBeDisabled();
  expect(screen.getByLabelText("Saving wall changes…")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "All Artworks, 1 artwork" })).toBeEnabled();

  const hung = { ...published.items[0], itemId: "item-b" as never, placementId: "save-b", saveLocalId: "save-b" };
  await act(async () => save.resolve({ ...published, revision: 4, items: [...published.items, hung] }));
  expect(screen.queryByLabelText("Saving wall changes…")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await fireEvent(screen.getAllByRole("button", { name: "The Milkmaid" })[0], "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  });
  await waitFor(() => expect(mockTransport.setLayout).toHaveBeenCalledTimes(2));
  expect(mockTransport.setLayout).toHaveBeenLastCalledWith(
    expect.objectContaining({
      revision: 4,
      items: [expect.objectContaining({ placementId: "save-a" }), expect.objectContaining({ placementId: "save-b" })],
    }),
    expect.anything(),
  );
});

it("cancels an in-flight save when its owner changes without retaining a stale wall or error", async () => {
  await openWall();
  const { promise, resolve: resolveSave } = Promise.withResolvers<OwnerWall>();
  mockTransport.setLayout.mockReturnValueOnce(promise);
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await chooseWallColor("Burgundy");
  await waitFor(() => expect(mockTransport.setLayout).toHaveBeenCalledTimes(1));
  const context = mockTransport.setLayout.mock.calls[0][1];
  await act(() => {
    mockToken = null;
    switchOwner("device:guest", "guest-scope");
  });
  expect(context.signal.aborted).toBe(true);
  await act(async () => resolveSave({ ...published, revision: 4, color: "#6C2F2B" }));
  expect(screen.queryByRole("button", { name: "The Milkmaid" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry saving" })).toBeNull();
  expect(await screen.findByRole("button", { name: "Scan Artwork" })).toBeOnTheScreen();
});

it("persists resizing directly from the wall without opening a sheet", async () => {
  await openWall();
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await fireEvent.press(screen.getByRole("button", { name: "The Milkmaid" }));
  await fireEvent(screen.getByRole("button", { name: "The Milkmaid" }), "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  });
  await waitFor(() => expect(mockTransport.setLayout).toHaveBeenCalledTimes(1));
  expect(mockTransport.setLayout).toHaveBeenCalledWith(
    expect.objectContaining({
      items: [
        expect.objectContaining({ layout: expect.objectContaining({ width: published.items[0].layout.width + 0.04 }) }),
      ],
    }),
    expect.anything(),
  );
  expect(screen.queryByRole("header", { name: "Edit Frame" })).toBeNull();
});

it("moves the artwork below aside when a new frame makes one taller, saving both together", async () => {
  const landscape = {
    ...published.items[0],
    layout: { x: 0.1, y: 0.2, width: 0.5, frame: "black" as const, layer: 0 },
    artwork: { ...published.items[0].artwork, media: { kind: "placeholder" as const, width: 2, height: 1 } },
  };
  const below = {
    ...published.items[0],
    itemId: "item-b" as never,
    placementId: "save-b",
    saveLocalId: "save-b",
    layout: { x: 0.1, y: 0.63, width: 0.5, frame: "black" as const, layer: 1 },
    artwork: { ...published.items[0].artwork, title: "Sunflowers" },
  };
  mockTransport.getMine.mockResolvedValue({ ...published, items: [landscape, below] });
  await openWall();
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await fireEvent.press(screen.getByRole("button", { name: "The Milkmaid" }));
  await fireEvent.press(screen.getByRole("button", { name: "Frame" }));
  await fireEvent.press(screen.getByRole("button", { name: "Carved Leaf" }));
  await waitFor(() => expect(mockTransport.setLayout).toHaveBeenCalledTimes(1));
  const { items } = mockTransport.setLayout.mock.calls[0][0];
  expect(items[0].layout).toEqual({ ...landscape.layout, frame: "carved-leaf" });
  expect(items[1].layout).toEqual({ ...below.layout, y: expect.any(Number) });
  expect(items[1].layout.y).toBeGreaterThan(below.layout.y);
});

it("offers to load the wall instead of a spinner or an empty wall while the account scope is still missing", async () => {
  switchOwner("account:a");
  await render(<CollectionWall works={libraryWorks} onEditingChange={jest.fn()} />);
  expect(screen.getByRole("header", { name: "Your wall hasn’t loaded yet." })).toBeOnTheScreen();
  expect(screen.queryByText("Choose saved artworks for your public wall.")).toBeNull();
  expect(screen.getByRole("button", { name: "Load Wall" })).toBeOnTheScreen();
  expect(mockTransport.getMine).not.toHaveBeenCalled();
});

it("does not call the wall empty when its first read fails, and hangs the artworks after a retry", async () => {
  mockTransport.getMine.mockRejectedValueOnce(new Error("Network request failed"));
  await render(<CollectionWall works={libraryWorks} />);
  await fireEvent(await screen.findByLabelText("Collection wall"), "layout", {
    nativeEvent: { layout: { width: 393, height: 440, y: 60 } },
  });
  expect(screen.getByRole("alert")).toHaveTextContent("Your wall could not load. Check your connection and try again.");
  expect(screen.queryByText("No artworks on your wall yet.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Load wall" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("button", { name: "The Milkmaid" })).toBeOnTheScreen();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("treats a missing profile on refresh as a state rather than an error", async () => {
  mockProfileId = null;
  mockTransport.getMine.mockRejectedValue(new ConvexError({ code: "profile_required" }));
  const { result } = await renderHook(() => useCollectionWall([]));
  await waitFor(() => expect(result.current.profileRequired).toBe(true));
  await act(() => result.current.refresh());
  expect(result.current.profileRequired).toBe(true);
  expect(result.current.error).toBeUndefined();
  expect(result.current.loading).toBe(false);
});

it("does not report a refresh aborted by unmounting, but reports a cancellation in an active wall and allows retry", async () => {
  const view = await renderHook(() => useCollectionWall([]));
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  mockTransport.getMine.mockImplementationOnce(
    ({ signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error("fetch failed: Fetch request has been canceled")));
      }),
  );
  let refreshing!: Promise<void>;
  await act(async () => {
    refreshing = view.result.current.refresh();
  });
  const context = mockTransport.getMine.mock.calls.at(-1)![0];
  expect(context.signal.aborted).toBe(false);
  await view.unmount();
  await refreshing;
  expect(context.signal.aborted).toBe(true);
  expect(Sentry.captureException).not.toHaveBeenCalled();

  const next = await renderHook(() => useCollectionWall([]));
  await waitFor(() => expect(next.result.current.loading).toBe(false));
  mockTransport.getMine.mockRejectedValueOnce(new Error("fetch failed: Fetch request has been canceled"));
  await act(() => next.result.current.refresh());
  expect(next.result.current.error).toBe("Your wall could not load. Check your connection and try again.");
  expect(next.result.current.loading).toBe(false);
  expect(Sentry.captureException).toHaveBeenCalledWith(
    expect.objectContaining({ message: "fetch failed: Fetch request has been canceled" }),
    expect.objectContaining({ tags: { operation: "wall.load" } }),
  );
  await act(() => next.result.current.refresh());
  expect(next.result.current.error).toBeUndefined();
  expect(next.result.current.acknowledged).toEqual(published);
  await next.unmount();
});

it("re-reads the wall each time the screen regains focus after the first load", async () => {
  await openWall();
  expect(mockTransport.getMine).toHaveBeenCalledTimes(1);
  mockTransport.getMine.mockResolvedValue({ ...published, items: [] });
  await act(async () => {
    mockFocus?.();
  });
  await waitFor(() => expect(screen.queryByRole("button", { name: "The Milkmaid" })).toBeNull());
  expect(mockTransport.getMine).toHaveBeenCalledTimes(2);
});

it("never re-reads the wall over an unsaved change, so its save error stays until it is saved or discarded", async () => {
  const { result } = await renderHook(() => useCollectionWall([]));
  await waitFor(() => expect(result.current.loading).toBe(false));
  mockTransport.setLayout.mockRejectedValueOnce(new Error("Network request failed"));
  await act(async () => {
    result.current.repository.setLayoutDraft({ color: "#6C2F2B", items: [] });
    await result.current.repository
      .publishLayout()
      .catch(() => result.current.setError("Your wall change was not saved."));
  });
  await act(() => result.current.refresh());
  expect(mockTransport.getMine).toHaveBeenCalledTimes(1);
  expect(result.current).toMatchObject({
    error: "Your wall change was not saved.",
    layoutDraft: { color: "#6C2F2B" },
    loading: false,
  });
});

it("drops a failed read's error once another screen saves the wall, but not the error of its own unsaved change", async () => {
  const { result } = await renderHook(() => useCollectionWall([]));
  const other = await renderHook(() => useCollectionWall([]));
  await waitFor(() => expect(result.current.loading || other.result.current.loading).toBe(false));
  const saveElsewhere = () =>
    act(async () => {
      const { repository } = other.result.current;
      repository.setLayoutDraft({ color: "#45524B", items: [] });
      await repository.publishLayout();
    });
  mockTransport.getMine.mockRejectedValueOnce(new Error("Network request failed"));
  await act(() => result.current.refresh());
  expect(result.current.error).toBe("Your wall could not load. Check your connection and try again.");
  await saveElsewhere();
  expect(result.current).toMatchObject({ error: undefined, draft: { color: "#45524B" } });

  await act(async () => {
    result.current.repository.setLayoutDraft({ color: "#6C2F2B", items: [] });
    result.current.setError("Your wall change was not saved.");
  });
  await saveElsewhere();
  expect(result.current.error).toBe("Your wall change was not saved.");
});

it("re-reads a signed-out wall on focus after another screen changed it", async () => {
  mockToken = null;
  switchOwner("device:refocused-wall", "guest-scope");
  const work = {
    owner: "device:refocused-wall",
    localId: "refocus-save",
    savedAt: 1,
    title: "Water Lilies",
    artist: "Claude Monet",
  };
  await insertSavedWork(work, "device:refocused-wall");
  await render(<CollectionWall works={[work as SavedWork]} />);
  expect(await screen.findByText("Choose saved artworks for your wall.")).toBeOnTheScreen();
  // An artwork's detail screen hangs it through its own repository.
  const detail = createLocalWallRepository();
  detail.connect();
  await detail.refresh();
  detail.setLayoutDraft({
    color: "#6C2F2B",
    items: [
      {
        placementId: "refocus-placement",
        saveLocalId: work.localId,
        layout: { x: 0, y: 0, width: 0.5, layer: 0, frame: "black" },
      },
    ],
  });
  await detail.publishLayout();
  detail.dispose();
  await act(async () => {
    mockFocus?.();
  });
  await fireEvent(await screen.findByLabelText("Collection wall"), "layout", {
    nativeEvent: { layout: { width: 393, height: 440, y: 60 } },
  });
  expect(await screen.findByRole("button", { name: "Water Lilies" })).toBeOnTheScreen();
});

it("publishes the wall arranged before sign-in once the account's wall reads empty", async () => {
  await insertSavedWork(
    { localId: "claimed-save", savedAt: 1, title: "Water Lilies", artist: "Claude Monet" },
    "account:a",
  );
  const layout = { x: 0, y: 0, width: 0.5, layer: 0, frame: "black" as const };
  await setSetting(
    "wall:account:a",
    JSON.stringify({ color: "#6C2F2B", items: [{ placementId: "claimed", saveLocalId: "claimed-save", layout }] }),
  );
  mockTransport.getMine.mockResolvedValue({ ...published, items: [] });
  await renderHook(() => useCollectionWall([]));
  await waitFor(() => expect(mockTransport.setLayout).toHaveBeenCalledTimes(1));
  expect(mockTransport.setLayout.mock.calls[0][0]).toMatchObject({
    color: "#6C2F2B",
    items: [{ placementId: "claimed", saveLocalId: "claimed-save", layout }],
  });
  await waitFor(async () => expect(await getSetting("wall:account:a")).toBeUndefined());
});

it("does not reload the wall when only the auth token rotates", async () => {
  const { result, rerender } = await renderHook(() => useCollectionWall([]));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(mockTransport.getMine).toHaveBeenCalledTimes(1);
  mockToken = "rotated-token";
  await rerender(undefined);
  expect(result.current.loading).toBe(false);
  expect(mockTransport.getMine).toHaveBeenCalledTimes(1);
});

it("shows a blank wall to an account without a profile until it has art to hang", async () => {
  mockProfileId = null;
  mockTransport.getMine.mockRejectedValue(new ConvexError({ code: "profile_required" }));
  await render(<CollectionWall works={[]} onEditingChange={jest.fn()} />);
  await fireEvent.press(await screen.findByRole("button", { name: "Scan Artwork" }));
  expect(mockPush).toHaveBeenLastCalledWith("/scan");
  expect(screen.queryByRole("header", { name: "Your Public Wall" })).toBeNull();
});

it("asks an account without a profile to create one before choosing artworks", async () => {
  mockProfileId = null;
  mockTransport.getMine.mockRejectedValueOnce(new ConvexError({ code: "profile_required" }));
  const view = await render(<CollectionWall works={libraryWorks} />);
  await fireEvent.press(await screen.findByRole("button", { name: "Choose Artworks" }));
  expect(screen.getByRole("header", { name: "Your Public Wall" })).toBeOnTheScreen();
  mockProfileId = published.profileId;
  await view.rerender(<CollectionWall works={libraryWorks} />);
  await fireEvent.press(screen.getByRole("button", { name: "Create Profile" }));
  expect(screen.queryByRole("header", { name: "Your Public Wall" })).toBeNull();
  expect(await screen.findByRole("button", { name: "Edit Wall" })).toBeOnTheScreen();
});

async function openWallWithoutProfile() {
  mockProfileId = null;
  mockTransport.getMine.mockRejectedValueOnce(new ConvexError({ code: "profile_required" }));
  const view = await render(<CollectionWall works={[]} />);
  await screen.findByRole("button", { name: "Scan Artwork" });
  expect(screen.queryByRole("button", { name: "Edit Wall" })).toBeNull();
  return {
    createProfileElsewhere: () => {
      mockProfileId = published.profileId;
      return view.rerender(<CollectionWall works={[]} />);
    },
  };
}

it("shows the new wall and its wallpaper once a profile is created on another screen or phone", async () => {
  mockTransport.getMine.mockResolvedValue({ ...published, revision: 0, items: [] });
  const { createProfileElsewhere } = await openWallWithoutProfile();
  await createProfileElsewhere();
  await fireEvent.press(await screen.findByRole("button", { name: "Edit Wall" }));
  await fireEvent.press(screen.getByRole("button", { name: "Wallpaper" }));
  expect(screen.getByRole("button", { name: "Sage" })).toBeSelected();
  expect(mockTransport.getMine).toHaveBeenCalledTimes(2);
});

it("says when a new profile's wall could not load, and shows it on the next try", async () => {
  const { createProfileElsewhere } = await openWallWithoutProfile();
  mockTransport.getMine.mockRejectedValueOnce(new Error("Network request failed"));
  await createProfileElsewhere();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Your wall could not load. Check your connection and try again.",
  );
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("button", { name: "Edit Wall" })).toBeOnTheScreen();
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each([false, true])("loads local draft artwork proportions, tolerating a missing photo (%s)", async (missing) => {
  const getSize = jest.spyOn(Image, "getSize").mockImplementation(async () => {
    if (missing) throw new Error("File missing");
    return { width: 600, height: 900 };
  });
  try {
    const works = [
      {
        owner: "account:a",
        localId: "save-b",
        cropPath: "crops/sunflowers.jpg",
        title: "Sunflowers",
        artist: "Vincent van Gogh",
      },
    ] as SavedWork[];
    const { result } = await renderHook(() => useCollectionWall(works));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(() =>
      result.current.repository.setLayoutDraft({
        color: "#CDD0CA",
        items: [
          {
            placementId: "save-b",
            saveLocalId: "save-b",
            layout: published.items[0].layout,
          },
        ],
      }),
    );
    expect(result.current.pieces[0].artwork.title).toBe("Sunflowers");
    await waitFor(() => expect(wallAspect(result.current.pieces[0])).toBeCloseTo(missing ? 1 : 600 / 900));
    expect(mockTransport.setLayout).not.toHaveBeenCalled();
  } finally {
    getSize.mockRestore();
  }
});

it("opens the selected wall photo in the private artwork album", async () => {
  mockTransport.getMine.mockResolvedValue({
    ...published,
    items: [{ ...published.items[0], photoLocalId: "detail-photo" }],
  });
  await render(<CollectionWall works={[{ localId: "save-a" } as SavedWork]} />);
  await fireEvent(screen.getByLabelText("Collection wall"), "layout", {
    nativeEvent: { layout: { width: 393, y: 0 } },
  });
  await fireEvent.press(await screen.findByRole("button", { name: "The Milkmaid" }));
  expect(mockPush).toHaveBeenCalledWith({
    pathname: "/saved/[savedId]",
    params: { savedId: "save-a", photoId: "detail-photo" },
  });
});

it("scrolls a newly hung artwork into view", async () => {
  const scrollTo = jest.spyOn(ScrollView.prototype as ScrollViewInstance, "scrollTo");
  try {
    await openWall();
    await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
    await addSunflowers();
    await waitFor(() => {
      const call = scrollTo.mock.calls.find(
        ([options]) => typeof options === "object" && options && "y" in options && (options.y ?? 0) > 0,
      );
      expect((call?.[0] as { y: number } | undefined)?.y).toBeGreaterThan(0);
    });
    expect(screen.getByRole("button", { name: "Sunflowers" })).toBeOnTheScreen();
  } finally {
    scrollTo.mockRestore();
  }
});

it("keeps artwork tools contextual and lets the picker add artwork without reselecting hung pieces", async () => {
  await openWall();
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  expect(screen.queryByRole("button", { name: "Frame" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "The Milkmaid" }));
  expect(screen.getByRole("button", { name: "Frame" })).toBeEnabled();
  await fireEvent.press(screen.getByRole("button", { name: "Deselect artwork" }));
  await fireEvent.press(screen.getByRole("button", { name: "Add art" }));
  await fireEvent.press(screen.getByRole("checkbox", { name: "Sunflowers" }));
  expect(mockTransport.setLayout).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Add 1 artwork to wall" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeEnabled());
  expect(screen.getByRole("button", { name: "Sunflowers" })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Deselect artwork" }));
  expect(screen.queryByRole("button", { name: "Frame" })).toBeNull();
  expect(mockTransport.setLayout).toHaveBeenCalledTimes(1);
});

it("saves an empty wall’s wallpaper with Done", async () => {
  mockTransport.getMine.mockResolvedValue({ ...published, items: [] });
  await render(<CollectionScreen />);
  await fireEvent.press(await screen.findByRole("button", { name: "Edit Wall" }));
  expect(screen.queryByRole("button", { name: "Visits" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Wallpaper" }));
  await fireEvent.press(screen.getByRole("button", { name: "Burgundy" }));
  await fireEvent.press(screen.getByRole("button", { name: "Trellis" }));
  expect(screen.getByRole("button", { name: "Done" })).toBeEnabled();
  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Wallpaper" })).toBeEnabled());
  expect(mockTransport.setLayout).toHaveBeenCalledWith(
    expect.objectContaining({ color: "#6C2F2B", pattern: "trellis", items: [] }),
    expect.anything(),
  );
  await fireEvent.press(screen.getByRole("button", { name: "Wallpaper" }));
  expect(screen.getByRole("button", { name: "Burgundy" })).toBeSelected();
  expect(screen.getByRole("button", { name: "Trellis" })).toBeSelected();
  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
  expect(screen.getByRole("button", { name: "Wall" })).toBeSelected();
  const wallpapers = screen.root!.queryAll((node) => {
    const style = StyleSheet.flatten(node.props.style);
    return style?.backgroundColor === "#6C2F2B" && !!style.experimental_backgroundImage;
  });
  expect(wallpapers).toHaveLength(1);
  expect(wallpapers[0]).toHaveStyle({ experimental_backgroundImage: expect.stringContaining("linear-gradient") });
});

it("shows a blank wall and opens Scan when there is no saved art", async () => {
  mockTransport.getMine.mockResolvedValue({ ...published, items: [] });
  await render(<CollectionWall works={[]} />);
  await fireEvent.press(await screen.findByRole("button", { name: "Scan Artwork" }));
  expect(mockPush).toHaveBeenLastCalledWith("/scan");
  expect(screen.getByRole("header", { name: "No artworks on your wall yet." })).toBeOnTheScreen();
  expect(screen.getByText("Scan an artwork to add it to your collection.")).toBeOnTheScreen();
  expect(screen.queryByText("No saved artworks yet.")).toBeNull();
  const { promise, resolve: settle } = Promise.withResolvers<OwnerWall>();
  mockTransport.getMine.mockReturnValue(promise);
  await act(async () => {
    mockFocus?.();
  });
  expect(screen.queryByLabelText("Refreshing wall")).toBeNull();
  expect(await screen.findByLabelText("Refreshing wall")).toBeOnTheScreen();
  await act(async () => {
    settle({ ...published, items: [] });
  });
  expect(screen.queryByLabelText("Refreshing wall")).toBeNull();
});

it("shows only the pull spinner while a pull refreshes the wall", async () => {
  mockTransport.getMine.mockResolvedValue({ ...published, items: [] });
  await render(<CollectionWall works={[]} />);
  await screen.findByText("No artworks on your wall yet.");
  const { promise, resolve: settle } = Promise.withResolvers<OwnerWall>();
  mockTransport.getMine.mockReturnValue(promise);
  await act(async () => {
    void lastRefreshControl().onRefresh?.();
  });
  expect(lastRefreshControl().refreshing).toBe(true);
  expect(screen.queryByLabelText("Refreshing wall")).toBeNull();
  await act(async () => {
    settle({ ...published, items: [] });
  });
  expect(lastRefreshControl().refreshing).toBe(false);
});

it("opens the editor from an empty wall when saved art is available", async () => {
  mockTransport.getMine.mockResolvedValue({ ...published, items: [] });
  await render(<CollectionWall works={libraryWorks} />);
  await fireEvent.press(await screen.findByRole("button", { name: "Choose Artworks" }));
  await fireEvent.press(await screen.findByRole("checkbox", { name: "Sunflowers" }));
  await fireEvent.press(screen.getByRole("button", { name: "Add 1 artwork to wall" }));
  expect(screen.getByRole("header", { name: "Edit Wall" })).toBeOnTheScreen();
  expect(mockTransport.setLayout).toHaveBeenCalledWith(
    expect.objectContaining({
      items: [expect.objectContaining({ saveLocalId: "save-b" })],
    }),
    expect.anything(),
  );
});

it("uses the crop and its proportions on the wall while preserving the full photo to open", async () => {
  const owner = "device:cropped-wall";
  switchOwner(owner, "crop-scope");
  mockToken = null;
  const work = {
    owner,
    localId: "cropped-work",
    title: "Water Lilies",
    artist: "Monet",
    savedAt: 1,
    photoPath: "full-capture.jpg",
    cropPath: "painting-crop.jpg",
    cropPhotoLocalId: "cropped-work",
  } as SavedWork;
  await insertSavedWork(work, owner);
  addArtworkPhoto(
    { savedLocalId: work.localId, localId: "chosen-detail", path: "detail.jpg", kind: "detail", capturedAt: 2 },
    owner,
  );
  const getSize = jest.spyOn(Image, "getSize").mockImplementation(async () => ({ width: 600, height: 400 }));
  try {
    const { result } = await renderHook(() => useCollectionWall([work]));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(() =>
      result.current.repository.setLayoutDraft({
        color: "#FCFCF9",
        items: [
          {
            placementId: "crop-placement",
            saveLocalId: work.localId,
            photoLocalId: work.localId,
            layout: published.items[0].layout,
          },
        ],
      }),
    );
    await waitFor(() => expect(result.current.pieces[0].cropAspectRatio).toBe(1.5));
    expect(result.current.pieces[0]).toMatchObject({ cropPath: "painting-crop.jpg", photoLocalId: work.localId });
    expect(getSize).toHaveBeenCalledWith("file:///documents/painting-crop.jpg");
    await act(() =>
      result.current.repository.setLayoutDraft({
        color: "#FCFCF9",
        items: [
          {
            placementId: "crop-placement",
            saveLocalId: work.localId,
            photoLocalId: "chosen-detail",
            layout: published.items[0].layout,
          },
        ],
      }),
    );
    await waitFor(() => expect(result.current.pieces[0].cropPath).toBe("detail.jpg"));
  } finally {
    getSize.mockRestore();
  }
});

it("draws a crop of a wall label only once its owner picks that photo, like the public wall", async () => {
  const owner = "device:label-crop-wall";
  switchOwner(owner, "label-scope");
  mockToken = null;
  await insertSavedWork(
    { localId: "label-work", title: "Water Lilies", artist: "Monet", savedAt: 1, cropPath: "label-crop.jpg" },
    owner,
  );
  editArtworkPhoto("label-work", { kind: "label" }, owner);
  const work = (await getSavedWork("label-work", owner))!;
  const getSize = jest.spyOn(Image, "getSize").mockImplementation(async () => ({ width: 600, height: 200 }));
  try {
    const { result } = await renderHook(() => useCollectionWall([work]));
    await waitFor(() => expect(result.current.loading).toBe(false));
    const hang = (photoLocalId?: string) =>
      act(() =>
        result.current.repository.setLayoutDraft({
          color: "#FCFCF9",
          items: [
            { placementId: "placement", saveLocalId: work.localId, photoLocalId, layout: published.items[0].layout },
          ],
        }),
      );
    await hang();
    expect(result.current.pieces[0].cropPath).toBeUndefined();
    expect(wallAspect(result.current.pieces[0])).toBe(1);

    await hang(work.localId);
    expect(result.current.pieces[0].cropPath).toBe("label-crop.jpg");
    await waitFor(() => expect(wallAspect(result.current.pieces[0])).toBe(3));
  } finally {
    getSize.mockRestore();
  }
});

it.each([
  { photo: "kept", patch: { kind: "full" }, drawn: "the-crop.jpg" },
  { photo: "deleted", patch: { deletedAt: 3 }, drawn: undefined },
  { photo: "deleted label", patch: { kind: "label", deletedAt: 3 }, drawn: undefined },
] as const)("with no wall photo picked, draws the crop only of a photo still in the album: $photo", async (row) => {
  const owner = `device:${row.photo}-crop-wall`;
  switchOwner(owner, "unpicked-scope");
  mockToken = null;
  const localId = "unpicked-work";
  await insertSavedWork(
    { localId, title: "Water Lilies", artist: "Monet", savedAt: 1, cropPath: "the-crop.jpg" },
    owner,
  );
  addArtworkPhoto(
    { savedLocalId: localId, localId: "wall-label", path: "label.jpg", kind: "label", capturedAt: 2 },
    owner,
  );
  editArtworkPhoto(localId, row.patch, owner);
  const work = (await getSavedWork(localId, owner))!;
  const getSize = jest.spyOn(Image, "getSize").mockImplementation(async () => ({ width: 600, height: 200 }));
  try {
    const { result } = await renderHook(() => useCollectionWall([work]));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(() =>
      result.current.repository.setLayoutDraft({
        color: "#FCFCF9",
        items: [{ placementId: "placement", saveLocalId: localId, layout: published.items[0].layout }],
      }),
    );
    expect(result.current.pieces[0].cropPath).toBe(row.drawn);
  } finally {
    getSize.mockRestore();
  }
});

it("hangs new artworks clear of one that has only a wall label, whose crop is not drawn", async () => {
  await insertSavedWork({ localId: "save-b", title: "Sunflowers", artist: "", savedAt: 2, cropPath: "label-crop.jpg" });
  editArtworkPhoto("save-b", { kind: "label" });
  const works = [
    { ...libraryWorks[0], cropPath: "label-crop.jpg", cropPhotoLocalId: "save-b" },
    { ...libraryWorks[0], localId: "save-c", title: "Irises", savedAt: 1 },
    { ...libraryWorks[0], localId: "save-d", title: "Almond Blossom", savedAt: 0 },
  ];
  mockTransport.getMine.mockResolvedValue({ ...published, items: [] });
  const getSize = jest.spyOn(Image, "getSize").mockImplementation(async () => ({ width: 600, height: 200 }));
  try {
    await render(<CollectionWall works={works} />);
    await fireEvent.press(await screen.findByRole("button", { name: "Choose Artworks" }));
    for (const { title } of works) await fireEvent.press(await screen.findByRole("checkbox", { name: title }));
    await fireEvent.press(screen.getByRole("button", { name: "Add 3 artworks to wall" }));
    await waitFor(() => expect(mockTransport.setLayout).toHaveBeenCalledTimes(1));
    const [input] = mockTransport.setLayout.mock.calls[0] as Parameters<WallTransport["setLayout"]>;
    const [label, , below] = input.items.map((item) => item.layout);
    // The third hangs under the first, which takes a square placeholder's room rather than the wide crop's.
    expect(below.x).toBe(label.x);
    expect(below.y).toBeGreaterThan(label.y + label.width);
  } finally {
    getSize.mockRestore();
  }
});

it("keeps the old wall photo full after the crop source changes locally", async () => {
  const owner = "account:review-local";
  switchOwner(owner, "scope-a");
  await insertSavedWork(
    {
      localId: "review-work",
      title: "Painting",
      artist: "Artist",
      savedAt: 1,
      photoPath: "a.jpg",
      cropPath: "crop-a.jpg",
    },
    owner,
  );
  addArtworkPhoto(
    { savedLocalId: "review-work", localId: "photo-b", kind: "detail", path: "b.jpg", capturedAt: 2 },
    owner,
  );
  const item = {
    ...published.items[0],
    saveLocalId: "review-work",
    photoLocalId: "review-work",
    artwork: {
      ...published.items[0].artwork,
      media: {
        kind: "photo",
        width: 100,
        height: 100,
        reference: { kind: "wallItem", itemId: "item-a", photoLocalId: "review-work", variant: "crop" },
      },
    },
  };
  mockTransport.getMine.mockResolvedValue({ ...published, items: [item] });
  const getSize = jest.spyOn(Image, "getSize").mockImplementation(async () => ({ width: 100, height: 100 }));
  try {
    let work = (await getSavedWork("review-work", owner))!;
    const view = await renderHook(() => useCollectionWall([work]));
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    expect(view.result.current.pieces[0].cropPath).toBe("crop-a.jpg");
    replaceSavedCrop("review-work", "crop-b.jpg", null, "b.jpg", owner);
    work = (await getSavedWork("review-work", owner))!;
    await view.rerender(undefined);
    expect(view.result.current.pieces[0].cropPath).toBe("a.jpg");
  } finally {
    getSize.mockRestore();
  }
});

it("publishes a reviewed multi-artwork selection in one wall update", async () => {
  const works = [...libraryWorks, { ...libraryWorks[0], localId: "save-c", title: "Irises", savedAt: 1 }];
  await render(<CollectionWall works={works} />);
  await fireEvent.press(await screen.findByRole("button", { name: "Edit Wall" }));
  await fireEvent.press(screen.getByRole("button", { name: "Add art" }));
  await fireEvent.press(screen.getByRole("checkbox", { name: "Sunflowers" }));
  await fireEvent.changeText(screen.getByLabelText("Search artworks"), "Irises");
  await fireEvent.press(screen.getByRole("checkbox", { name: "Irises" }));
  await fireEvent.press(screen.getByRole("button", { name: "Review selected artworks" }));
  await fireEvent.press(screen.getByRole("button", { name: "Add 2 artworks to wall" }));
  await waitFor(() => expect(mockTransport.setLayout).toHaveBeenCalledTimes(1));
  const [input] = mockTransport.setLayout.mock.calls[0] as Parameters<WallTransport["setLayout"]>;
  expect(input.items.map((item) => item.saveLocalId)).toEqual(["save-a", "save-b", "save-c"]);
  // Each new artwork keeps the frame its scan was shown in; the one already hanging keeps its own.
  expect(input.items.map((item) => item.layout.frame)).toEqual([
    published.items[0].layout.frame,
    ...works.map((work) => startingFrame(work.savedAt)),
  ]);
  expect(screen.queryByRole("header", { name: "Selected Artworks" })).toBeNull();
});

it("releases a cancelled artwork addition and lets the same owner retry in a new session", async () => {
  const { promise: measurement, resolve: resolveSize } = Promise.withResolvers<{ width: number; height: number }>();
  const getSize = jest.spyOn(Image, "getSize").mockImplementation(() => measurement);
  try {
    await render(<CollectionWall works={[{ ...libraryWorks[0], cropPath: "sunflowers.jpg" }]} />);
    await fireEvent.press(await screen.findByRole("button", { name: "Edit Wall" }));
    await addSunflowers();
    expect(getSize).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Wall" })).toBeDisabled();

    mockTransport.getMine.mockResolvedValue({ ...published, scope: "scope-b" });
    await act(() => switchOwner("account:a", "scope-b"));
    await act(async () => {
      resolveSize({ width: 600, height: 800 });
      await measurement;
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Wall" })).toBeEnabled());
    expect(mockTransport.setLayout).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: "Add 1 artwork to wall" }));
    await waitFor(() => expect(mockTransport.setLayout).toHaveBeenCalledTimes(1));
    expect(mockTransport.setLayout).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: "scope-b",
        items: expect.arrayContaining([expect.objectContaining({ saveLocalId: "save-b" })]),
      }),
      expect.anything(),
    );
  } finally {
    getSize.mockRestore();
  }
});

it("closes the artwork picker for a page opened over it, and leaves Add ready for the return", async () => {
  const view = await openWall();
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  await fireEvent.press(screen.getByRole("button", { name: "Add art" }));
  expect(screen.getByRole("header", { name: "Add Artworks" })).toBeOnTheScreen();

  mockFocused = false;
  await view.rerender(<CollectionWall works={libraryWorks} onEditingChange={jest.fn()} />);
  expect(screen.queryByRole("header", { name: "Add Artworks" })).toBeNull();

  mockFocused = true;
  await view.rerender(<CollectionWall works={libraryWorks} onEditingChange={jest.fn()} />);
  expect(screen.queryByRole("header", { name: "Add Artworks" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Add art" }));
  expect(screen.getByRole("header", { name: "Add Artworks" })).toBeOnTheScreen();
});

it("says when artworks could not be added, and adds them on the next try", async () => {
  await openWall();
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  mockRandomUUID.mockImplementationOnce(() => {
    throw new Error("No random number");
  });
  await addSunflowers();
  expect(await screen.findByRole("alert")).toHaveTextContent("Artworks could not be added. Try again.");
  expect(mockTransport.setLayout).not.toHaveBeenCalled();

  await addSunflowers();
  await waitFor(() => expect(mockTransport.setLayout).toHaveBeenCalledTimes(1));
});

it("keeps Done outside the scrolling wall when the collection header is hidden for editing", async () => {
  await render(<CollectionWall works={libraryWorks} header={<Text>Collection header</Text>} />);
  await fireEvent.press(await screen.findByRole("button", { name: "Edit Wall" }));
  const canvasScroll = screen.root!.queryAll((node) => node.type === "RCTScrollView")[0];
  expect(within(canvasScroll).queryByRole("button", { name: "Done" })).toBeNull();
  expect(screen.getByRole("button", { name: "Done" })).toBeEnabled();
  expect(screen.queryByText("Collection header")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
  expect(screen.getByText("Collection header")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Edit Wall" })).toBeEnabled();
});
