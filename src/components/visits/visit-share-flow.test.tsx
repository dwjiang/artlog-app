import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import { ConvexError } from "convex/values";
import { useSyncExternalStore, type ReactNode } from "react";
import { Alert, type AlertButton } from "react-native";

import type { ArtworkPhoto } from "@/db/schema";
import { switchOwner } from "@/lib/account/owner-store";
import { captureFileUri } from "@/lib/files/photos";
import type { VisitSummary } from "@/lib/journal/visit-summaries";
import { playErrorHaptic, playSuccessHaptic, playToggleHaptic } from "@/lib/ui/haptics";
import type { useVisitSharing } from "@/lib/visits/use-visit-sharing";
import { createVisitSharingController } from "@/lib/visits/visit-sharing-controller";
import type { ShareState } from "@/lib/visits/visit-sharing-transport";

import { VisitShareLayout } from "./visit-share-flow";

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockDismiss = jest.fn();
const mockDismissTo = jest.fn();
const mockDismissAll = jest.fn();
const mockNavigate = jest.fn();
const mockReplace = jest.fn();
const mockToast = jest.fn();
const mockOfferNotifications = jest.fn();
const mockController = {
  load: jest.fn(),
  edit: jest.fn(() => true),
  publish: jest.fn(),
};
const mockPatchVisit = jest.fn();
const mockGrid = jest.fn();
const mockUseSharing = jest.fn();
const mockMentionQuery = jest.fn();
let mockAudience: string | undefined;
// Drag gestures cannot run under Jest, so the grid renders its items in order and exposes its props for reordering.
jest.mock("react-native-sortables", () => {
  const React = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    __esModule: true,
    default: {
      Grid: (props: {
        data: unknown[];
        keyExtractor: (item: unknown) => string;
        renderItem: (info: { item: unknown; index: number }) => React.ReactNode;
      }) => {
        mockGrid(props);
        return React.createElement(
          View,
          null,
          props.data.map((item, index) =>
            React.createElement(View, { key: props.keyExtractor(item) }, props.renderItem({ item, index })),
          ),
        );
      },
    },
  };
});
jest.mock("@/db/repos/visits", () => ({
  patchVisit: (...args: unknown[]) => mockPatchVisit(...args),
}));
jest.mock("@/lib/ui/haptics");
jest.mock("expo-file-system", () => ({
  Paths: { document: { uri: "file:///documents" } },
  File: class {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
    }
    get exists() {
      return !this.uri.includes("missing.jpg");
    }
  },
}));
jest.mock("@/lib/ui/toast", () => ({
  showToast: (...args: unknown[]) => mockToast(...args),
}));
jest.mock("@/lib/notifications/offer", () => ({ offerNotifications: () => mockOfferNotifications() }));
let mockPage: "index" | "photos" | "companions" = "index";
let mockSharing: ReturnType<typeof useVisitSharing>;
let mockPhotos: ArtworkPhoto[] = [];
let mockVisitLoading = false;
const mockVisit = {
  visibility: "public",
  localId: "visit",
  owner: "account:a",
  venueName: "Museum",
  visitedOn: "2024-02-29",
  reflection: "PRIVATE REFLECTION",
  works: [
    {
      localId: "save",
      title: "Water Lilies",
      artist: "Claude Monet",
      cropPath: null,
    },
  ],
} as VisitSummary;
jest.mock("@/lib/journal/use-visits", () => ({
  useVisits: () => ({
    owner: mockVisit.owner,
    visits: [mockVisit],
    loading: mockVisitLoading,
  }),
}));
jest.mock("expo-router/react-navigation", () => ({ useHeaderHeight: () => 116 }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }),
  useSafeAreaFrame: () => ({ x: 0, y: 0, width: 750, height: 1334 }),
}));
// A test may wire a real controller in place of the fixed state.
let mockLiveSharing: (() => ReturnType<typeof useVisitSharing>) | undefined;
jest.mock("@/lib/visits/use-visit-sharing", () => ({
  useVisitSharing: (...args: unknown[]) => {
    mockUseSharing(...args);
    return mockLiveSharing?.() ?? mockSharing;
  },
}));
// Keeps typed text in its own state like the real form, so a remount shows up as a lost name.
jest.mock("@/components/social/profile-form", () => {
  const { useState } = jest.requireActual("react");
  const { TextInput } = jest.requireActual("react-native");
  return {
    ProfileForm: () => {
      const [name, setName] = useState("");
      return <TextInput accessibilityLabel="Name" value={name} onChangeText={setName} />;
    },
  };
});
const mockFriend = (profileId: string, name: string, username: string) => ({
  profileId,
  name,
  username,
  avatar: "vermeer" as const,
  publishedWallCount: 0,
});
let mockFriends = [mockFriend("maya", "Maya Chen", "maya"), mockFriend("jonah", "Jonah Park", "jonahp")];
jest.mock("@/lib/social/use-social-session", () => ({
  useSocialSession: () => ({ key: "a", scope: "owner", status: "ready", profileId: "me", offline: false }),
}));
jest.mock("@/lib/social/use-friends", () => ({
  useFriends: () => ({ data: mockFriends, loading: false, error: undefined, refresh: jest.fn() }),
}));
jest.mock("@/lib/social/use-social-query", () => ({
  useSocialQuery: (reference: never, args: unknown) => {
    const name = jest.requireActual("convex/server").getFunctionName(reference);
    if (name === "walls:getMine" && args !== "skip") {
      return {
        data: {
          scope: "owner",
          items: [
            { saveLocalId: "save", layout: { frame: "gilt", layer: 0 } },
            { saveLocalId: "save", layout: { frame: "oak", layer: 1 } },
          ],
        },
      };
    }
    if (name === "mentions:suggest") {
      mockMentionQuery(args);
    }
    return { data: [], refresh: jest.fn() };
  },
}));
jest.mock("@/components/settings/account-section", () => ({
  AccountSection: () => null,
}));
jest.mock("drizzle-orm/expo-sqlite", () => ({
  ...jest.requireActual("drizzle-orm/expo-sqlite"),
  useLiveQuery: () => ({ data: mockPhotos }),
}));
const mockPublishClaimedWall = jest.fn();
const mockWallRepository = { refresh: async () => {} };
jest.mock("@convex-dev/auth/react", () => ({ useAuthToken: () => "token" }));
jest.mock("@/lib/wall/use-wall-repository", () => ({
  useWallRepository: () => ({ acknowledged: null, layoutDraft: null, repository: mockWallRepository }),
}));
jest.mock("@/lib/wall/claimed-wall", () => ({ publishClaimedWall: () => mockPublishClaimedWall() }));
// The frame is decoration with nothing to read, so the test finds it by its finish.
jest.mock("@/components/collection/wall-frame", () => ({
  WallFrame: ({ frame, children }: { frame: string; children: ReactNode }) => {
    const { View } = jest.requireActual("react-native");
    return <View testID={`frame-${frame}`}>{children}</View>;
  },
}));
jest.mock("@/components/collection/saved-work-image", () => ({
  SavedWorkImage: ({ title, path, onError }: { title: string; path: string | null; onError?: () => void }) => {
    const { Text } = jest.requireActual("react-native");
    return (
      <Text onError={onError}>
        {title}: {path ?? "no selected photo"}
      </Text>
    );
  },
}));
// Like Expo Router's removal prevention: a blocked removal goes to the screen's callback, whose `repeat` performs it.
let mockGuard: { prevented: boolean; onPrevented?: (event: { repeat: () => void }) => void } = { prevented: false };
const mockRemove = (remove: () => void) =>
  mockGuard.prevented ? mockGuard.onPrevented?.({ repeat: remove }) : remove();
jest.mock("expo-router", () => {
  const React = jest.requireActual("react");
  const { Pressable, Text, View } = jest.requireActual("react-native");
  const ToolbarButton = ({
    children,
    disabled,
    onPress,
  }: {
    children: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
    >
      <Text>{children}</Text>
    </Pressable>
  );
  return {
    useRouter: () => ({ push: mockPush }),
    router: {
      push: (...args: unknown[]) => mockPush(...args),
      replace: (...args: unknown[]) => mockReplace(...args),
      navigate: (...args: unknown[]) => mockNavigate(...args),
      back: () => mockRemove(mockBack),
      dismiss: () => mockRemove(mockDismiss),
      dismissTo: (...args: unknown[]) => mockDismissTo(...args),
      dismissAll: () => mockRemove(mockDismissAll),
    },
    usePreventRemove: (prevented: boolean, onPrevented: (event: { repeat: () => void }) => void) => {
      mockGuard = { prevented, onPrevented };
      return () => {
        mockGuard.prevented = false;
      };
    },
    useLocalSearchParams: () => ({ visitId: "visit", saveId: "save", audience: mockAudience }),
    useFocusEffect: (effect: () => void) => React.useEffect(effect, [effect]),
    useSegments: () => ["visit-share", "[visitId]"],
    useNavigation: () => ({ getState: () => undefined }),
    Stack: Object.assign(
      () => {
        const screens = jest.requireActual("./visit-share-flow");
        return React.createElement(
          mockPage === "photos"
            ? screens.VisitSharePhotosScreen
            : mockPage === "companions"
              ? screens.VisitShareCompanionsScreen
              : screens.VisitShareScreen,
        );
      },
      {
        Screen: () => null,
        Toolbar: Object.assign(View, { View, Button: ToolbarButton }),
      },
    ),
  };
});
beforeEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  mockGuard = { prevented: false };
  mockPage = "index";
  mockAudience = undefined;
  mockLiveSharing = undefined;
  mockFriends = [mockFriend("maya", "Maya Chen", "maya"), mockFriend("jonah", "Jonah Park", "jonahp")];
  mockVisit.owner = "account:a";
  mockVisit.visibility = "public";
  mockVisitLoading = false;
  mockPhotos = [];
  mockVisit.works = [
    {
      localId: "save",
      title: "Water Lilies",
      artist: "Claude Monet",
      cropPath: null,
    },
  ] as VisitSummary["works"];
  mockSharing = {
    acknowledged: {
      audience: "public",
      postId: null,
      status: "private",
      removed: false,
      revision: 0,
      saveLocalIds: [],
      reflection: mockVisit.reflection,
      companions: [],
    },
    draft: {
      audience: "public",
      visitLocalId: "visit",
      revision: 0,
      saveLocalIds: ["save"],
      reflection: mockVisit.reflection,
      color: "#CDD0CA",
      pattern: "stripe",
      companionIds: [],
    },
    profileRequired: false,
    conflict: false,
    busy: false,
    controller: mockController,
    token: "token",
  } as unknown as ReturnType<typeof useVisitSharing>;
});

it.each([
  { page: "index", ready: () => screen.getByRole("button", { name: "Post" }) },
  { page: "photos", ready: () => screen.getByRole("checkbox", { name: "Share detail photo" }) },
  { page: "companions", ready: () => screen.getByLabelText("Search friends") },
] as const)("shows progress before and during draft loading on $page, then allows retry", async ({ page, ready }) => {
  mockPage = page;
  const { draft } = mockSharing;
  mockSharing.draft = null;
  const view = await render(<VisitShareLayout />);
  expect(screen.getByRole("progressbar", { name: "Preparing sharing…" })).toBeOnTheScreen();
  expect(screen.queryByText("Preparing sharing…")).toBeNull();
  mockSharing.busy = true;
  await view.rerender(<VisitShareLayout />);
  expect(screen.getByRole("progressbar", { name: "Preparing sharing…", busy: true })).toBeOnTheScreen();
  expect(screen.queryByText(/no longer/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  mockSharing.busy = false;
  mockSharing.error = "Connection failed";
  await view.rerender(<VisitShareLayout />);
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.getByText("Sharing could not load.")).toBeOnTheScreen();
  expect(screen.getByRole("alert")).toHaveTextContent("Connection failed");
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(mockController.load).toHaveBeenCalledTimes(2);
  mockSharing.error = undefined;
  mockSharing.draft = draft;
  if (page === "photos") {
    mockVisit.works[0].owner = mockVisit.owner;
    mockPhotos = [{ owner: mockVisit.owner, localId: "detail", kind: "detail", path: "detail.jpg" }] as ArtworkPhoto[];
  }
  await view.rerender(<VisitShareLayout />);
  expect(ready()).toBeOnTheScreen();
});

it("allows cancelling sharing before the draft loads", async () => {
  mockSharing.draft = null;
  await render(<VisitShareLayout />);
  await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
  expect(mockDismiss).toHaveBeenCalledTimes(1);
});

it.each(["photos", "companions"] as const)(
  "closes %s when the server confirms removal, even with a local draft",
  async (page) => {
    mockPage = page;
    mockSharing.acknowledged!.removed = true;
    await render(<VisitShareLayout />);
    expect(screen.getByText("Sharing is no longer open for this visit.")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(mockBack).toHaveBeenCalledTimes(1);
  },
);

it("reports a missing artwork only after the sharing draft is ready", async () => {
  mockPage = "photos";
  mockVisitLoading = true;
  mockVisit.works = [];
  const { draft } = mockSharing;
  mockSharing.draft = null;
  const view = await render(<VisitShareLayout />);
  expect(mockController.load).not.toHaveBeenCalled();
  mockVisitLoading = false;
  await view.rerender(<VisitShareLayout />);
  expect(mockController.load).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/no longer part of this visit/)).toBeNull();
  mockSharing.draft = draft;
  await view.rerender(<VisitShareLayout />);
  expect(screen.getByText("This artwork is no longer part of this visit.")).toBeOnTheScreen();
});

it("uses the explicitly selected visit photo on the tile and the wallpaper row, including a selected label", async () => {
  mockVisit.works[0].cropPath = "private-original.jpg";
  mockPhotos = [
    {
      owner: "account:a",
      localId: "chosen-label",
      savedLocalId: "save",
      visitLocalId: "visit",
      path: "selected-label.jpg",
      kind: "label",
      deletedAt: null,
    } as ArtworkPhoto,
  ];
  mockSharing.draft!.photoSelections = [{ saveLocalId: "save", photoLocalIds: ["chosen-label"] }];
  const view = await render(<VisitShareLayout />);
  expect(screen.getAllByText("Water Lilies: selected-label.jpg")).toHaveLength(2);
  mockSharing.draft!.photoSelections = [];
  await view.rerender(<VisitShareLayout />);
  expect(screen.queryByText("Water Lilies: selected-label.jpg")).toBeNull();
  expect(screen.getAllByText("Water Lilies: no selected photo")).toHaveLength(2);
});

it("can cancel a private visit preview without publishing a claimed wall", async () => {
  switchOwner(mockVisit.owner, "owner");
  mockSharing.draft!.audience = "private";
  await render(<VisitShareLayout />);
  await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
  expect(mockDismiss).toHaveBeenCalledTimes(1);
  expect(mockPublishClaimedWall).not.toHaveBeenCalled();
});

it("previews a framed crop and lets the owner check the full photos before posting", async () => {
  Object.assign(mockVisit.works[0], { cropPath: "crop.jpg", cropPhotoLocalId: "front" });
  const photo = { owner: "account:a", savedLocalId: "save", visitLocalId: "visit", deletedAt: null };
  mockPhotos = [
    { ...photo, localId: "front", path: "front.jpg", kind: "full" },
    { ...photo, localId: "detail", path: "detail.jpg", kind: "detail" },
  ] as ArtworkPhoto[];
  mockSharing.draft!.photoSelections = [{ saveLocalId: "save", photoLocalIds: ["front", "detail"] }];
  const view = await render(<VisitShareLayout />);
  expect(within(screen.getByTestId("frame-gilt")).getByText("Water Lilies: crop.jpg")).toBeOnTheScreen();
  expect(screen.getByText(/Your post includes the full photos/)).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "View Water Lilies, 2 photos" }));
  const original = screen.getByRole("image", { name: "Original photo of Water Lilies" });
  expect(original.queryAll((node) => !!node.props.source).map((node) => node.props.source)).toEqual([
    [{ uri: captureFileUri("front.jpg") }],
  ]);
  await fireEvent.press(screen.getByRole("button", { name: "Close" }));
  expect(mockController.publish).not.toHaveBeenCalled();
  mockSharing.draft!.photoSelections = [{ saveLocalId: "save", photoLocalIds: ["detail"] }];
  await view.rerender(<VisitShareLayout />);
  expect(screen.queryByTestId("frame-gilt")).toBeNull();
  expect(screen.queryByText(/Your post includes the full photos/)).toBeNull();
  expect(screen.queryByText("Water Lilies: crop.jpg")).toBeNull();
});

async function previewFramedPhoto(path: string | null, storageId: string | null = null) {
  Object.assign(mockVisit.works[0], { cropPath: "crop.jpg", cropPhotoLocalId: "front" });
  mockPhotos = [
    {
      owner: "account:a",
      savedLocalId: "save",
      visitLocalId: "visit",
      localId: "front",
      kind: "full",
      path,
      storageId,
      recoveryStorageId: null,
      deletedAt: null,
    } as ArtworkPhoto,
  ];
  mockSharing.draft!.photoSelections = [{ saveLocalId: "save", photoLocalIds: ["front"] }];
  await render(<VisitShareLayout />);
}

it("previews the next selected photo when a crop outlives its only original", async () => {
  Object.assign(mockVisit.works[0], { cropPath: "crop.jpg", cropPhotoLocalId: "front", cropStorageId: "crop" });
  const photo = { owner: "account:a", savedLocalId: "save", visitLocalId: "visit", deletedAt: null };
  mockPhotos = [
    { ...photo, localId: "front", path: "missing.jpg", kind: "full", storageId: null, recoveryStorageId: null },
    { ...photo, localId: "detail", path: "detail.jpg", kind: "detail" },
  ] as ArtworkPhoto[];
  mockSharing.draft!.photoSelections = [{ saveLocalId: "save", photoLocalIds: ["front", "detail"] }];
  await render(<VisitShareLayout />);
  expect(screen.getAllByText("Water Lilies: detail.jpg")).toHaveLength(2);
  expect(screen.queryByText(/Your post includes the full photos/)).toBeNull();
  expect(screen.getByRole("button", { name: "Choose photos for Water Lilies, 1 of 1 selected" })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Post" }));
  expect(mockController.publish).toHaveBeenCalledWith(mockVisit.reflection, []);
});

it("keeps a framed preview when the lost local original has a server copy", async () => {
  await previewFramedPhoto("missing.jpg", "backed-up");
  expect(screen.getByText("Water Lilies: crop.jpg")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "View Water Lilies" }));
  expect(mockPush).toHaveBeenCalledWith(expect.objectContaining({ pathname: "/visit-share/[visitId]/photos" }));
});

it("includes the previewed crop in the media to sync before posting", async () => {
  await previewFramedPhoto("front.jpg");
  await fireEvent.press(screen.getByRole("button", { name: "Post" }));
  expect(mockController.publish).toHaveBeenCalledWith(mockVisit.reflection, ["save"]);
});

it("falls back to the selected original and posts without waiting for an unreadable crop", async () => {
  await previewFramedPhoto("front.jpg");
  await fireEvent(screen.getByText("Water Lilies: crop.jpg"), "error");
  expect(screen.queryByTestId("frame-gilt")).toBeNull();
  expect(within(screen.getByTestId("art-band")).getByText("Water Lilies: front.jpg")).toBeOnTheScreen();
  expect(screen.queryByText(/Your post includes the full photos/)).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Post" }));
  expect(mockController.publish).toHaveBeenCalledWith(mockVisit.reflection, []);
});

it("opens the photo choices when a framed original is unavailable on this iPhone", async () => {
  await previewFramedPhoto(null);
  await fireEvent.press(screen.getByRole("button", { name: "View Water Lilies" }));
  expect(mockPush).toHaveBeenCalledWith({
    pathname: "/visit-share/[visitId]/photos",
    params: { visitId: "visit", saveId: "save" },
  });
});

it("counts only the selected photos that are still available on the wallpaper row", async () => {
  const photo = { owner: "account:a", savedLocalId: "save", visitLocalId: "visit", kind: "full", deletedAt: null };
  mockPhotos = [
    { ...photo, localId: "front", path: "front.jpg" },
    { ...photo, localId: "detail", path: "detail.jpg" },
    { ...photo, localId: "gone", path: "gone.jpg", deletedAt: 1 },
  ] as ArtworkPhoto[];
  mockSharing.draft!.photoSelections = [{ saveLocalId: "save", photoLocalIds: ["front", "detail", "gone"] }];
  const view = await render(<VisitShareLayout />);
  expect(screen.getByLabelText("Water Lilies, Claude Monet, 2 photos")).toBeOnTheScreen();
  mockSharing.draft!.photoSelections = [{ saveLocalId: "save", photoLocalIds: ["front", "gone"] }];
  await view.rerender(<VisitShareLayout />);
  expect(screen.getByLabelText("Water Lilies, Claude Monet")).toBeOnTheScreen();
});

it("does not use another owner, visit, artwork, deleted, or unselected photo for the feed preview", async () => {
  mockVisit.works[0].cropPath = "private-original.jpg";
  const photo = {
    owner: "account:a",
    localId: "chosen",
    savedLocalId: "save",
    visitLocalId: "visit",
    path: "must-stay-private.jpg",
    kind: "full",
    deletedAt: null,
  } as ArtworkPhoto;
  mockPhotos = [
    { ...photo, owner: "account:b" },
    { ...photo, visitLocalId: "other-visit" },
    { ...photo, savedLocalId: "other-save" },
    { ...photo, deletedAt: 1 },
    { ...photo, localId: "unselected" },
  ];
  mockSharing.draft!.photoSelections = [{ saveLocalId: "save", photoLocalIds: ["chosen"] }];
  await render(<VisitShareLayout />);
  expect(screen.getAllByText("Water Lilies: no selected photo")).toHaveLength(2);
  expect(screen.queryByText(/must-stay-private|private-original/)).toBeNull();
});

it("shows a left-out artwork with the photo including it would add, never its label photo", async () => {
  const photo = {
    owner: "account:a",
    savedLocalId: "save",
    visitLocalId: "visit",
    deletedAt: null,
  };
  mockPhotos = [
    { ...photo, localId: "label", path: "label.jpg", kind: "label" },
    { ...photo, localId: "full", path: "artwork.jpg", kind: "full" },
  ] as ArtworkPhoto[];
  mockSharing.draft = { ...mockSharing.draft!, saveLocalIds: [] };
  await render(<VisitShareLayout />);
  expect(screen.getByText("Water Lilies: artwork.jpg")).toBeOnTheScreen();
  expect(screen.queryByTestId("art-band")).toBeNull();
  expect(screen.getByRole("checkbox", { name: "Share Water Lilies", checked: false })).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: /Choose photos/ })).toBeNull();
});

it("numbers the shared artworks in order and opens a shared artwork's photo choice from its tile", async () => {
  mockVisit.works = ["a", "b", "c", "d", "e"].map((id) => ({
    localId: id,
    title: `Work ${id}`,
    artist: "",
    cropPath: null,
  })) as VisitSummary["works"];
  mockPhotos = [
    {
      owner: "account:a",
      localId: "photo",
      savedLocalId: "d",
      visitLocalId: "visit",
      path: "photo.jpg",
      kind: "full",
      deletedAt: null,
    } as ArtworkPhoto,
  ];
  mockSharing.draft = { ...mockSharing.draft!, saveLocalIds: ["d", "b", "a", "c"] };
  await render(<VisitShareLayout />);
  expect(screen.getByText("4 of 5 · drag to reorder")).toBeOnTheScreen();
  const order = mockGrid.mock.lastCall![0].data.map((work: { localId: string }) => work.localId);
  expect(order).toEqual(["d", "b", "a", "c", "e"]);
  expect(screen.getByRole("checkbox", { name: "Share Work d", value: { text: "1" } })).toBeOnTheScreen();
  expect(screen.getByRole("checkbox", { name: "Share Work a", value: { text: "3" } })).toBeOnTheScreen();
  expect(screen.getByRole("checkbox", { name: "Share Work c", value: { text: "4" } })).toBeOnTheScreen();
  expect(screen.getByRole("checkbox", { name: "Share Work e", checked: false })).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: /Choose photos for Work e/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /Select all/ })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Choose photos for Work d, 0 of 1 selected" }));
  expect(mockPush).toHaveBeenCalledWith({
    pathname: "/visit-share/[visitId]/photos",
    params: { visitId: "visit", saveId: "d" },
  });
});

it("saves a dragged order and offers Move earlier and Move later as its accessible alternative", async () => {
  mockVisit.works = ["a", "b", "c"].map((id) => ({
    localId: id,
    title: `Work ${id}`,
    artist: "",
    cropPath: null,
  })) as VisitSummary["works"];
  mockSharing.draft = { ...mockSharing.draft!, saveLocalIds: ["a", "b", "c"] };
  await render(<VisitShareLayout />);
  const { data, onDragEnd } = mockGrid.mock.lastCall![0];
  await act(() => onDragEnd({ data: [data[2], data[0], data[1]] }));
  expect(mockController.edit).toHaveBeenLastCalledWith({ saveLocalIds: ["c", "a", "b"] });
  const workC = screen.getByRole("checkbox", { name: "Share Work c" });
  await fireEvent(workC, "accessibilityAction", { nativeEvent: { actionName: "moveEarlier" } });
  expect(mockController.edit).toHaveBeenLastCalledWith({ saveLocalIds: ["a", "c", "b"] });
  await fireEvent(screen.getByRole("checkbox", { name: "Share Work a" }), "accessibilityAction", {
    nativeEvent: { actionName: "moveEarlier" },
  });
  expect(mockController.edit).toHaveBeenCalledTimes(2);
});

it("keeps a left-out artwork in its place and includes it there again", async () => {
  mockVisit.works = ["a", "b", "c"].map((id) => ({
    localId: id,
    title: `Work ${id}`,
    artist: "",
    cropPath: null,
  })) as VisitSummary["works"];
  mockSharing.draft = { ...mockSharing.draft!, saveLocalIds: ["a", "b", "c"] };
  const view = await render(<VisitShareLayout />);
  await fireEvent.press(screen.getByRole("checkbox", { name: "Share Work b", checked: true }));
  expect(mockController.edit).toHaveBeenLastCalledWith({ saveLocalIds: ["a", "c"] });
  expect(playToggleHaptic).toHaveBeenLastCalledWith(false);
  mockSharing.draft = { ...mockSharing.draft, saveLocalIds: ["a", "c"] };
  await view.rerender(<VisitShareLayout />);
  const grid = mockGrid.mock.lastCall![0].data.map((work: { localId: string }) => work.localId);
  expect(grid).toEqual(["a", "b", "c"]);
  expect(screen.getByRole("checkbox", { name: "Share Work c", value: { text: "2" } })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("checkbox", { name: "Share Work b", checked: false }));
  expect(mockController.edit).toHaveBeenLastCalledWith({ saveLocalIds: ["a", "b", "c"] });
  expect(playToggleHaptic).toHaveBeenLastCalledWith(true);
});

it("chooses an artwork's shared photos on its own screen, all at once or one by one, without captions", async () => {
  mockPage = "photos";
  const photo = { owner: "account:a", savedLocalId: "save", visitLocalId: "visit", deletedAt: null, caption: "Mine" };
  mockPhotos = [
    { ...photo, localId: "lost", path: "missing.jpg", kind: "full", storageId: null, recoveryStorageId: null },
    { ...photo, localId: "full", path: "full.jpg", kind: "full" },
    { ...photo, localId: "label", path: "label.jpg", kind: "label" },
  ] as ArtworkPhoto[];
  mockVisit.works[0].owner = "account:a";
  mockSharing.draft = {
    ...mockSharing.draft!,
    photoSelections: [{ saveLocalId: "save", photoLocalIds: ["lost", "full"] }],
  };
  const view = await render(<VisitShareLayout />);
  expect(screen.queryByText("Water Lilies")).toBeNull();
  expect(screen.getByText("1 of 2 photos selected")).toBeOnTheScreen();
  expect(screen.getByLabelText("full artwork photo", { includeHiddenElements: true })).toHaveProp(
    "contentFit",
    "contain",
  );
  expect(screen.queryByText("Full artwork")).toBeNull();
  expect(screen.queryByText("Mine")).toBeNull();
  expect(screen.queryByText(/stay private/)).toBeNull();
  expect(screen.queryByRole("button", { name: /Done/ })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Select all" }));
  expect(mockController.edit).toHaveBeenLastCalledWith({
    photoSelections: [{ saveLocalId: "save", photoLocalIds: ["full", "label"] }],
  });
  await fireEvent.press(screen.getByRole("checkbox", { name: "Share full artwork photo", checked: true }));
  expect(mockController.edit).toHaveBeenLastCalledWith({ photoSelections: [] });
  expect(playToggleHaptic).toHaveBeenCalledTimes(1);
  expect(playToggleHaptic).toHaveBeenLastCalledWith(false);
  mockSharing.draft = {
    ...mockSharing.draft,
    photoSelections: [{ saveLocalId: "save", photoLocalIds: ["full", "label"] }],
  };
  await view.rerender(<VisitShareLayout />);
  await fireEvent.press(screen.getByRole("button", { name: "Deselect all" }));
  expect(mockController.edit).toHaveBeenLastCalledWith({ photoSelections: [] });
  mockSharing.busy = true;
  await view.rerender(<VisitShareLayout />);
  expect(screen.getByRole("button", { name: "Deselect all" })).toBeDisabled();
  expect(screen.getByRole("checkbox", { name: "Share full artwork photo", checked: true })).toBeDisabled();
});

it("identifies a missing visit photo visually and to VoiceOver", async () => {
  mockPage = "photos";
  mockVisit.works[0].owner = mockVisit.owner;
  mockPhotos = [
    {
      owner: mockVisit.owner,
      savedLocalId: "save",
      visitLocalId: "visit",
      localId: "detail",
      path: null,
      storageId: null,
      recoveryStorageId: null,
      kind: "detail",
    },
  ] as ArtworkPhoto[];
  await render(<VisitShareLayout />);
  expect(screen.getByText("Unavailable")).toBeOnTheScreen();
  expect(screen.getByRole("checkbox", { name: "Share detail photo" })).toHaveProp(
    "accessibilityHint",
    "Photo unavailable on this iPhone.",
  );
});

it("offers profile creation before sharing", async () => {
  mockSharing.profileRequired = true;
  await render(<VisitShareLayout />);
  expect(screen.getByRole("button", { name: "Create profile" })).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeOnTheScreen();
});

it.each(["index", "photos", "companions"] as const)("directs guests on %s to sign in before sharing", async (page) => {
  mockPage = page;
  mockVisit.owner = "device:guest";
  await render(<VisitShareLayout />);
  expect(mockController.load).not.toHaveBeenCalled();
  expect(mockReplace).toHaveBeenCalledWith({
    pathname: "/sign-in",
    params: { context: "visit", visitId: "visit" },
  });
});

describe("loading the sharing session", () => {
  let token: string | null;
  let getState: jest.Mock<Promise<ShareState>>;
  let controller: ReturnType<typeof createVisitSharingController>;
  // Convex Auth hands out a new token on each refresh, and the share flow reloads its state for it.
  const refreshToken = async (view: Awaited<ReturnType<typeof render>>, reload: Promise<ShareState>) => {
    getState.mockReturnValueOnce(reload);
    token = "refreshed-token";
    await view.rerender(<VisitShareLayout />);
    await waitFor(() => expect(getState).toHaveBeenCalledTimes(2));
  };
  const openProfileForm = async () => {
    const view = await render(<VisitShareLayout />);
    await fireEvent.press(await screen.findByRole("button", { name: "Create profile" }));
    await fireEvent.changeText(screen.getByLabelText("Name"), "Ada Lovelace");
    return view;
  };
  const rejection = () => {
    let reject!: (cause: unknown) => void;
    const promise = new Promise<ShareState>((_, fail) => {
      reject = fail;
    });
    return { promise, reject };
  };
  beforeEach(() => {
    token = "token";
    getState = jest
      .fn<Promise<ShareState>, unknown[]>()
      .mockRejectedValue(new ConvexError({ code: "profile_required" }));
    controller = createVisitSharingController({
      visitLocalId: "visit",
      saveLocalIds: () => ["save"],
      transport: { getState, publish: jest.fn() },
      capture: () => ({ owner: "account:a", scope: "scope", token, isCurrent: () => true }),
      subscribeOwner: () => () => {},
      flush: async () => {},
    });
    const useLiveSharing = () => ({
      ...useSyncExternalStore(controller.subscribe, controller.getSnapshot),
      controller,
      token,
    });
    mockLiveSharing = useLiveSharing;
  });
  afterEach(() => controller.dispose());

  it.each(["photos", "companions"] as const)(
    "returns a direct %s link to profile setup with the same visit and audience",
    async (page) => {
      mockPage = page;
      mockAudience = "friends";
      await render(<VisitShareLayout />);
      await waitFor(() =>
        expect(mockDismissTo).toHaveBeenCalledWith({
          pathname: "/visit-share/[visitId]",
          params: { visitId: "visit", audience: "friends" },
        }),
      );
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    },
  );

  it("offers retry without a token and resumes automatically when authentication returns", async () => {
    token = null;
    const view = await render(<VisitShareLayout />);
    expect(screen.getByRole("alert")).toHaveTextContent("Sign in and wait for your journal to sync before sharing.");
    expect(screen.queryByRole("progressbar")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(getState).not.toHaveBeenCalled();

    token = "restored-token";
    await view.rerender(<VisitShareLayout />);
    expect(await screen.findByRole("button", { name: "Create profile" })).toBeOnTheScreen();
    expect(getState).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the typed name while a reload runs and again asks for a profile", async () => {
    const view = await openProfileForm();
    const reload = rejection();
    await refreshToken(view, reload.promise);
    expect(screen.getByLabelText("Name")).toHaveDisplayValue("Ada Lovelace");
    await act(async () => reload.reject(new ConvexError({ code: "profile_required" })));
    expect(screen.getByLabelText("Name")).toHaveDisplayValue("Ada Lovelace");
  });

  it("keeps the typed name when the reload fails on the network", async () => {
    const view = await openProfileForm();
    const reload = rejection();
    await refreshToken(view, reload.promise);
    await act(async () => reload.reject(new Error("Network request failed")));
    expect(controller.getSnapshot().profileRequired).toBe(false);
    expect(screen.getByLabelText("Name")).toHaveDisplayValue("Ada Lovelace");
  });
});

it("carries the wrap-up's Friends choice into the draft and through guest sign-in without changing visibility", async () => {
  mockAudience = "friends";
  mockVisit.visibility = "private";
  const view = await render(<VisitShareLayout />);
  expect(mockUseSharing).toHaveBeenCalledWith("visit", ["save"], "friends");
  expect(mockPatchVisit).not.toHaveBeenCalled();
  expect(mockController.publish).not.toHaveBeenCalled();
  mockVisit.owner = "device:guest";
  await view.rerender(<VisitShareLayout />);
  expect(mockReplace).toHaveBeenCalledWith({
    pathname: "/sign-in",
    params: { context: "visit", visitId: "visit", audience: "friends" },
  });
});

it("styles the wallpaper row with the wall's picker, holding Post until Done", async () => {
  await render(<VisitShareLayout />);
  expect(screen.queryByRole("header", { name: "Wallpaper" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Style post" }));
  expect(screen.getByRole("header", { name: "Wallpaper" })).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Style post" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Post" })).toBeNull();
  expect(screen.getByRole("button", { name: "Sage", selected: true })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Forest" }));
  expect(mockController.edit).toHaveBeenLastCalledWith({ color: "#45524B", pattern: "stripe" });
  await fireEvent.press(screen.getByRole("button", { name: "Dots" }));
  expect(mockController.edit).toHaveBeenLastCalledWith({ color: "#CDD0CA", pattern: "dots" });
  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("header", { name: "Wallpaper" })).toBeNull();
  expect(screen.getByRole("button", { name: "Post" })).toBeOnTheScreen();
  expect(mockController.publish).not.toHaveBeenCalled();
});

it("frames the artwork chosen in the band, and says the frame follows it", async () => {
  const work = mockVisit.works[0];
  mockVisit.works = [
    { ...work, cropPath: "crop.jpg", cropPhotoLocalId: "front" },
    { ...work, localId: "plain", title: "The Rock" },
    { ...work, localId: "wave", title: "The Wave", cropPath: "wave.jpg", cropPhotoLocalId: "wave-front", frame: "mat" },
  ];
  const photo = { owner: "account:a", visitLocalId: "visit", kind: "full", path: "front.jpg", deletedAt: null };
  mockPhotos = [
    { ...photo, savedLocalId: "save", localId: "front" },
    { ...photo, savedLocalId: "plain", localId: "plain-front" },
    { ...photo, savedLocalId: "wave", localId: "wave-front" },
  ] as ArtworkPhoto[];
  Object.assign(mockSharing.draft!, {
    saveLocalIds: ["save", "plain", "wave"],
    photoSelections: mockPhotos.map((row) => ({ saveLocalId: row.savedLocalId, photoLocalIds: [row.localId] })),
  });
  const view = await render(<VisitShareLayout />);
  const band = () => within(screen.getByTestId("art-band"));
  // One hangs on the wall; the other keeps the frame picked for it.
  expect(within(band().getByTestId("frame-gilt")).getByText("Water Lilies: crop.jpg")).toBeOnTheScreen();
  expect(within(band().getByTestId("frame-mat")).getByText("The Wave: wave.jpg")).toBeOnTheScreen();

  await fireEvent.press(screen.getByRole("button", { name: "Style post" }));
  expect(screen.getByRole("button", { name: "Wallpaper", selected: true })).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "View The Wave" })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Frames" }));
  expect(screen.queryByRole("button", { name: "Sage" })).toBeNull();
  expect(screen.getByRole("header", { name: "Water Lilies" })).toBeOnTheScreen();
  expect(screen.getByText("This also updates your wall and past posts.")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Antique Gold", selected: true })).toBeOnTheScreen();
  expect(band().getByRole("button", { name: "Water Lilies", selected: true })).toBeOnTheScreen();
  // A photo with no cut-out has no frame to change.
  expect(band().queryByRole("button", { name: "The Rock" })).toBeNull();

  await fireEvent.press(band().getByRole("button", { name: "The Wave", selected: false }));
  expect(screen.queryByRole("image", { name: "Original photo of The Wave" })).toBeNull();
  expect(screen.getByRole("header", { name: "The Wave" })).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Museum Mat", selected: true })).toBeOnTheScreen();
  const first = { saveLocalId: "save", expectedFrame: "gilt", frame: "oak" } as const;
  mockSharing.draft!.frames = [first];
  await view.rerender(<VisitShareLayout />);
  await fireEvent.press(screen.getByRole("button", { name: "Carved Leaf" }));
  const wave = { saveLocalId: "wave", expectedFrame: "mat", frame: "carved-leaf" } as const;
  const frames = [first, wave];
  expect(mockController.edit).toHaveBeenLastCalledWith({ frames });
  mockSharing.draft!.frames = frames;
  await view.rerender(<VisitShareLayout />);
  expect(within(band().getByTestId("frame-carved-leaf")).getByText("The Wave: wave.jpg")).toBeOnTheScreen();
  expect(within(band().getByTestId("frame-oak")).getByText("Water Lilies: crop.jpg")).toBeOnTheScreen();

  await fireEvent.press(screen.getByRole("button", { name: "Natural Oak" }));
  expect(mockController.edit).toHaveBeenLastCalledWith({ frames: [first, { ...wave, frame: "oak" }] });
  await fireEvent.press(screen.getByRole("button", { name: "Museum Mat" }));
  expect(mockController.edit).toHaveBeenLastCalledWith({ frames: [first] });

  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("button", { name: "Carved Leaf" })).toBeNull();
  expect(screen.getByRole("button", { name: "View The Wave" })).toBeOnTheScreen();
  expect(mockController.publish).not.toHaveBeenCalled();
});

it("offers Private, Friends, and Public in the form without posting", async () => {
  await render(<VisitShareLayout />);
  expect(screen.getByRole("button", { name: "Public", selected: true })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Friends" }));
  expect(mockController.edit).toHaveBeenCalledWith({ audience: "friends" });
  await fireEvent.press(screen.getByRole("button", { name: "Private" }));
  expect(mockController.edit).toHaveBeenCalledWith({ audience: "private" });
  expect(mockController.publish).not.toHaveBeenCalled();
});

it.each([
  ["private", "public"],
  ["public", "friends"],
] as const)("suggests mentions for the draft's %s → %s audience change", async (saved, chosen) => {
  mockVisit.visibility = saved;
  mockSharing.draft = { ...mockSharing.draft!, audience: chosen };
  await render(<VisitShareLayout />);
  const input = screen.getByLabelText("Notes");
  await fireEvent.changeText(input, "@maya");
  await fireEvent(input, "selectionChange", { nativeEvent: { selection: { start: 5, end: 5 } } });
  expect(mockMentionQuery).toHaveBeenLastCalledWith({
    query: "maya",
    place: { kind: "visit", audience: chosen, companionIds: [] },
  });
});

it("saves only the note before posting and returns Home on success", async () => {
  mockPatchVisit.mockResolvedValue(undefined);
  mockSharing.draft = { ...mockSharing.draft!, audience: "friends" };
  mockController.publish.mockResolvedValueOnce("failed").mockResolvedValueOnce("published");
  await render(<VisitShareLayout />);
  expect(screen.getByLabelText("Notes")).toHaveTextContent("PRIVATE REFLECTION");
  expect(screen.queryByRole("button", { name: /Edit note|Save note/ })).toBeNull();
  await fireEvent.changeText(screen.getByLabelText("Notes"), "Stayed for the blue.");
  expect(mockPatchVisit).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Post" }));
  expect(mockPatchVisit.mock.calls).toEqual([
    ["visit", { reflection: "Stayed for the blue." }, "account:a", { sync: true }],
  ]);
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(playErrorHaptic).toHaveBeenCalledTimes(1);
  expect(playSuccessHaptic).not.toHaveBeenCalled();
  mockPatchVisit.mockClear();
  await fireEvent.press(screen.getByRole("button", { name: "Post" }));
  expect(mockPatchVisit).not.toHaveBeenCalled();
  expect(mockController.publish).toHaveBeenLastCalledWith("Stayed for the blue.", []);
  expect(playSuccessHaptic).toHaveBeenCalledTimes(1);
  expect(mockToast).toHaveBeenCalledWith("Shared with friends.");
  expect(mockOfferNotifications).toHaveBeenCalledTimes(1);
  expect(mockDismissAll).toHaveBeenCalledTimes(1);
  expect(mockNavigate).toHaveBeenCalledWith({
    pathname: "/",
    params: { feed: "friends", posted: expect.any(String) },
  });
});

it("does not widen a private visit before its note is removed from the post", async () => {
  mockVisit.visibility = "private";
  mockSharing.acknowledged = { ...mockSharing.acknowledged!, audience: "private", status: "active", postId: "post" };
  mockSharing.draft = { ...mockSharing.draft!, audience: "public", withoutReflection: true };
  mockController.publish.mockResolvedValueOnce("failed");
  await render(<VisitShareLayout />);
  await fireEvent.press(screen.getByRole("button", { name: "Update" }));
  expect(mockController.publish).toHaveBeenCalledTimes(1);
  expect(mockPatchVisit).not.toHaveBeenCalled();
  expect(mockNavigate).not.toHaveBeenCalled();
});

it("keeps an excluded note out of the share form until the author includes it", async () => {
  mockSharing.draft = { ...mockSharing.draft!, withoutReflection: true };
  await render(<VisitShareLayout />);
  const toggle = screen.getByRole("switch", { name: "Include visit note" });
  expect(toggle).not.toBeChecked();
  expect(screen.queryByLabelText("Notes")).toBeNull();
  await fireEvent.press(toggle);
  expect(mockController.edit).toHaveBeenCalledWith({ withoutReflection: false });
  expect(mockPatchVisit).not.toHaveBeenCalled();
});

it("previews the refreshed note when the author includes it again after a conflict", async () => {
  const view = await render(<VisitShareLayout />);
  await fireEvent(screen.getByLabelText("Notes"), "focus");
  mockSharing.draft = { ...mockSharing.draft!, withoutReflection: true, reflection: "Updated elsewhere" };
  await view.rerender(<VisitShareLayout />);
  expect(screen.queryByLabelText("Notes")).toBeNull();
  mockSharing.draft = { ...mockSharing.draft!, withoutReflection: false };
  await view.rerender(<VisitShareLayout />);
  expect(screen.getByLabelText("Notes")).toHaveTextContent("Updated elsewhere");
  expect(mockPatchVisit).not.toHaveBeenCalled();
});

it("saves edits to the journal when the author leaves the note out of the post", async () => {
  mockController.publish.mockResolvedValueOnce("published");
  const view = await render(<VisitShareLayout />);
  await fireEvent.changeText(screen.getByLabelText("Notes"), "Just for me.");
  await fireEvent.press(screen.getByRole("switch", { name: "Include visit note" }));
  expect(mockController.edit).toHaveBeenCalledWith({ withoutReflection: true });
  mockSharing.draft = { ...mockSharing.draft!, withoutReflection: true };
  await view.rerender(<VisitShareLayout />);
  expect(screen.queryByLabelText("Notes")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Post" }));
  expect(mockPatchVisit).toHaveBeenCalledWith("visit", { reflection: "Just for me." }, "account:a", { sync: true });
  expect(mockController.publish).toHaveBeenCalledTimes(1);
});

it("updates an already shared visit and posts a private visit without changing its visibility", async () => {
  mockVisit.visibility = "private";
  mockSharing.draft = { ...mockSharing.draft!, audience: "private" };
  mockSharing.acknowledged = { ...mockSharing.acknowledged!, status: "active", postId: "post" as never };
  mockController.publish.mockResolvedValueOnce("published");
  await render(<VisitShareLayout />);
  await fireEvent.press(screen.getByRole("button", { name: "Update" }));
  expect(mockPatchVisit).not.toHaveBeenCalled();
  expect(mockController.publish).toHaveBeenCalledTimes(1);
  expect(mockToast).toHaveBeenCalledWith("Visit posted. Only you can see it.");
  expect(mockOfferNotifications).not.toHaveBeenCalled();
  expect(mockNavigate).toHaveBeenCalledWith({
    pathname: "/",
    params: { feed: "friends", posted: expect.any(String) },
  });
});

it("holds the Post slot with a busy indicator and disables Cancel until posting settles", async () => {
  let settle!: (outcome: string) => void;
  mockController.publish.mockReturnValueOnce(new Promise<string>((resolve) => (settle = resolve)));
  await render(<VisitShareLayout />);
  await fireEvent.press(screen.getByRole("button", { name: "Post" }));
  expect(screen.getByRole("progressbar", { name: "Posting", busy: true })).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Post" })).toBeNull();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await act(async () => settle("failed"));
  expect(screen.queryByRole("progressbar", { name: "Posting" })).toBeNull();
  expect(screen.getByRole("button", { name: "Post" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
});

it("keeps the form when posting throws and lets the person cancel out", async () => {
  mockController.publish.mockRejectedValueOnce(new Error("Unavailable"));
  mockSharing.draft = { ...mockSharing.draft!, audience: "friends" };
  await render(<VisitShareLayout />);
  await fireEvent.press(screen.getByRole("button", { name: "Post" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/could not be posted/);
  expect(playErrorHaptic).toHaveBeenCalledTimes(1);
  expect(mockNavigate).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
  expect(mockDismiss).toHaveBeenCalledTimes(1);
});

it("names who came along and opens the friends picker from Went with", async () => {
  mockSharing.draft!.companionIds = ["maya", "jonah"] as never;
  await render(<VisitShareLayout />);

  const row = screen.getByRole("button", { name: "Went with Maya Chen and Jonah Park" });
  await fireEvent.press(row);

  expect(mockPush).toHaveBeenCalledWith({
    pathname: "/visit-share/[visitId]/companions",
    params: { visitId: "visit" },
  });
});

it("keeps a companion from the published post who is missing from the friend list", async () => {
  mockFriends = [];
  mockSharing.acknowledged!.companions = [mockFriend("maya", "Maya Chen", "maya")] as never;
  mockSharing.draft!.companionIds = ["maya"] as never;
  await render(<VisitShareLayout />);

  expect(screen.getByRole("button", { name: "Went with Maya Chen" })).toBeOnTheScreen();
});

it("filters companions by username and restores checked friends when search is cleared", async () => {
  mockPage = "companions";
  mockSharing.draft!.companionIds = ["maya"] as never;
  await render(<VisitShareLayout />);

  await fireEvent.changeText(screen.getByLabelText("Search friends"), "jonahp");
  expect(screen.queryByRole("checkbox", { name: "Maya Chen" })).toBeNull();
  await fireEvent.press(screen.getByRole("checkbox", { name: "Jonah Park" }));
  expect(mockController.edit).toHaveBeenCalledWith({ companionIds: ["maya", "jonah"] });
  await fireEvent.press(screen.getByRole("button", { name: "Clear search" }));
  expect(screen.getByRole("checkbox", { name: "Maya Chen" })).toBeChecked();
});

it("picks friends who came along into the draft, up to ten", async () => {
  mockPage = "companions";
  mockSharing.draft!.companionIds = ["jonah"] as never;
  await render(<VisitShareLayout />);

  expect(screen.getByRole("checkbox", { name: "Jonah Park" })).toBeChecked();
  await fireEvent.press(screen.getByRole("checkbox", { name: "Maya Chen" }));
  expect(mockController.edit).toHaveBeenLastCalledWith({ companionIds: ["jonah", "maya"] });
  expect(playToggleHaptic).toHaveBeenLastCalledWith(true);
  await fireEvent.press(screen.getByRole("checkbox", { name: "Jonah Park" }));
  expect(mockController.edit).toHaveBeenLastCalledWith({ companionIds: [] });
  expect(playToggleHaptic).toHaveBeenLastCalledWith(false);

  mockFriends = Array.from({ length: 11 }, (_, index) => mockFriend(`f${index}`, `Friend ${index}`, `f${index}`));
  mockSharing.draft!.companionIds = mockFriends.slice(1).map((friend) => friend.profileId) as never;
  await screen.rerender(<VisitShareLayout />);
  expect(screen.getByRole("checkbox", { name: "Friend 0" })).toBeDisabled();
  expect(screen.getByRole("checkbox", { name: "Friend 1" })).toBeEnabled();
  expect(screen.getByText("You can add up to 10 people.")).toBeOnTheScreen();
});

it("offers Find friends when there is no one to pick", async () => {
  mockPage = "companions";
  mockFriends = [];
  await render(<VisitShareLayout />);

  await fireEvent.press(screen.getByRole("button", { name: "Find friends" }));
  expect(mockPush).toHaveBeenCalledWith("/people");
});

describe("leaving Share visit before posting", () => {
  let alert: jest.SpyInstance;
  const discardButton = (text: string) =>
    (alert.mock.lastCall as [string, undefined, AlertButton[]])[2].find((button) => button.text === text)!;
  beforeEach(() => {
    alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  });

  it("closes without asking while the draft is as it opened", async () => {
    await render(<VisitShareLayout />);
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(mockDismiss).toHaveBeenCalledTimes(1);
    expect(alert).not.toHaveBeenCalled();
  });

  it.each([
    ["a changed audience", () => fireEvent.press(screen.getByRole("button", { name: "Friends" }))],
    ["a typed note", () => fireEvent.changeText(screen.getByLabelText("Notes"), "Stayed for the blue.")],
    ["a left-out artwork", () => fireEvent.press(screen.getByRole("checkbox", { name: "Share Water Lilies" }))],
  ])("asks before Cancel or a swipe throws away %s", async (_edit, edit) => {
    await render(<VisitShareLayout />);
    await edit();
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(alert).toHaveBeenCalledWith("Discard your edits?", undefined, expect.any(Array));
    await act(() => discardButton("Keep Editing").onPress?.());
    expect(mockDismiss).not.toHaveBeenCalled();
    await act(() => discardButton("Discard Edits").onPress?.());
    expect(mockDismiss).toHaveBeenCalledTimes(1);
    expect(mockController.publish).not.toHaveBeenCalled();
  });

  it("closes without asking when the sharing state refused the edit", async () => {
    mockController.edit.mockReturnValueOnce(false);
    await render(<VisitShareLayout />);
    await fireEvent.press(screen.getByRole("button", { name: "Friends" }));
    expect(mockController.edit).toHaveBeenCalledWith({ audience: "friends" });
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(alert).not.toHaveBeenCalled();
    expect(mockDismiss).toHaveBeenCalledTimes(1);
  });

  it("asks after friends were picked on Went with", async () => {
    mockPage = "companions";
    const view = await render(<VisitShareLayout />);
    await fireEvent.press(screen.getByRole("checkbox", { name: "Maya Chen" }));
    mockPage = "index";
    await view.rerender(<VisitShareLayout />);
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(alert).toHaveBeenCalledWith("Discard your edits?", undefined, expect.any(Array));
    expect(mockDismiss).not.toHaveBeenCalled();
  });

  it("returns Home after posting the changes without asking", async () => {
    mockController.publish.mockResolvedValueOnce("published");
    await render(<VisitShareLayout />);
    await fireEvent.press(screen.getByRole("button", { name: "Friends" }));
    await fireEvent.press(screen.getByRole("button", { name: "Post" }));
    await waitFor(() => expect(mockDismissAll).toHaveBeenCalledTimes(1));
    expect(mockNavigate).toHaveBeenCalledWith({ pathname: "/", params: expect.any(Object) });
    expect(alert).not.toHaveBeenCalled();
  });
});
