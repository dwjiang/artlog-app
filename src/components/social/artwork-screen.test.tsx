import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { getFunctionName } from "convex/server";
import {
  AccessibilityInfo,
  DeviceEventEmitter,
  Dimensions,
  ScrollView,
  Text,
  type HostInstance,
  type TextInstance,
} from "react-native";

import { placeholderTone } from "@/components/image-placeholder";
import { Gallery } from "@/constants/theme";
import type { SharedArtwork } from "@/lib/social/types";

import { ArtworkScreen } from "./artwork-screen";

const mockQuery = jest.fn();
let mockSession = {
  key: "viewer",
  status: "ready",
  offline: false,
  token: "private-token",
  profileId: "viewer",
};
jest.mock("@/lib/social/use-social-session", () => ({
  useSocialSession: () => mockSession,
}));
jest.mock("@/lib/social/use-social-query", () => ({
  useSocialQuery: (...args: unknown[]) => mockQuery(...args),
}));
jest.mock("./report-toolbar", () => ({
  ReportToolbar: ({ kind, id }: { kind: string; id: string }) => {
    const { Text } = jest.requireActual("react-native");
    return <Text>{`Report ${kind} ${id}`}</Text>;
  },
}));
jest.mock("@/components/settings/account-section", () => ({
  AccountSection: () => null,
}));
const mockSetOptions = jest.fn();
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush }),
  useNavigation: () => ({ setOptions: mockSetOptions }),
}));
jest.mock("expo-router/react-navigation", () => ({ useHeaderHeight: () => 116 }));
jest.mock("@/lib/audio/use-listening");
jest.mock("@/lib/audio/use-cached-narration-duration", () => ({ useCachedNarrationDuration: () => undefined }));
const mockEnrichment = jest.fn();
jest.mock("@/lib/use-artwork-enrichment", () => ({ useArtworkEnrichment: () => mockEnrichment() }));
const mockResearch = jest.fn();
jest.mock("convex/react", () => ({ ...jest.requireActual("convex/react"), useMutation: () => mockResearch }));
jest.mock("expo-image", () => ({
  Image: (props: object) => {
    const { View } = jest.requireActual("react-native");
    return <View accessibilityRole="image" {...props} />;
  },
}));

const media = (photoLocalId: string): Extract<NonNullable<SharedArtwork["photos"]>[number], { kind: "photo" }> => ({
  kind: "photo",
  width: 200,
  height: 400,
  reference: {
    kind: "sharedVisit",
    postId: "post-a",
    itemId: "art-a" as never,
    photoLocalId,
  },
});
let artwork: SharedArtwork;
beforeEach(() => {
  jest.clearAllMocks();
  mockResearch.mockResolvedValue(true);
  process.env.EXPO_PUBLIC_CONVEX_SITE_URL = "https://test.convex.site";
  mockSession = {
    key: "viewer",
    status: "ready",
    offline: false,
    token: "private-token",
    profileId: "viewer",
  };
  artwork = {
    itemId: "art-a" as never,
    profileId: "author" as never,
    artwork: {
      title: "Starry Night",
      artist: "Vincent van Gogh",
      date: "1889",
      medium: "Oil on canvas",
      media: media("unselected-cover"),
    },
    photos: [media("selected-a"), media("selected-b")],
  };
  mockQuery.mockImplementation((query, args) => ({
    data: args === "skip" ? undefined : getFunctionName(query) === "sharedVisits:getArtwork" ? artwork : null,
    refresh: jest.fn(),
  }));
});

it("navigates only the selected shared photos and preserves authenticated media scope", async () => {
  await render(<ArtworkScreen kind="visit" postId="post-a" itemId="art-a" />);
  expect(screen.getByText("1 / 2")).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Add photos" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Adjust crop/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Show photo 1" })).toBeSelected();
  await fireEvent.press(screen.getByRole("button", { name: "Show photo 2" }));
  expect(screen.getByRole("button", { name: "Show photo 2" })).toBeSelected();
  await fireEvent.press(screen.getByRole("button", { name: "Show photo 1" }));
  expect(screen.getByRole("button", { name: "Show photo 1" })).toBeSelected();
  const photos = [1, 2].map((index) => screen.getByRole("image", { name: `Starry Night, photo ${index}` }));
  expect(photos.map((photo) => new URL(photo.props.source.uri).searchParams.get("photoLocalId"))).toEqual([
    "selected-a",
    "selected-b",
  ]);
  expect(photos.every((photo) => photo.props.source.headers.Authorization === "Bearer private-token")).toBe(true);
  expect(photos.every((photo) => photo.props.cachePolicy === "memory-disk")).toBe(true);
  expect(screen.getByText(/Vincent van Gogh/)).toBeOnTheScreen();
  expect(screen.getByRole("header", { name: "Starry Night" })).toBeOnTheScreen();
});

it("offers Report for someone else’s shared visit, not your own", async () => {
  const view = await render(<ArtworkScreen kind="visit" postId="post-a" itemId="art-a" />);
  expect(screen.getByText("Report sharedVisit post-a")).toBeOnTheScreen();
  mockSession = { ...mockSession, profileId: "author" };
  await view.rerender(<ArtworkScreen kind="visit" postId="post-a" itemId="art-a" />);
  expect(screen.queryByText(/^Report sharedVisit/)).toBeNull();
});

it("names the artwork in the bar only while its title is scrolled under the bar", async () => {
  // Native layout puts the title 500–540 pt down the scroll content.
  const nativeScroll = {} as HostInstance;
  const scrollRef = jest.spyOn(ScrollView.prototype, "getNativeScrollRef").mockReturnValue(nativeScroll);
  const measure = jest
    .spyOn(Text.prototype as TextInstance, "measureLayout")
    .mockImplementation((relativeTo, onSuccess) => {
      if (relativeTo === nativeScroll) onSuccess(20, 500, 362, 40);
    });
  try {
    await render(<ArtworkScreen kind="visit" postId="post-a" itemId="art-a" />);
    const title = screen.getByRole("header", { name: "Starry Night" });
    await fireEvent(title, "layout", { nativeEvent: { layout: { x: 0, y: 0, width: 362, height: 40 } } });
    const scrollTo = (y: number) => fireEvent.scroll(title, { nativeEvent: { contentOffset: { x: 0, y } } });
    await scrollTo(-116);
    await scrollTo(423);
    expect(mockSetOptions).toHaveBeenCalledWith({ title: "Starry Night" });
    expect(mockSetOptions).not.toHaveBeenCalledWith({ headerTitleStyle: expect.anything() });
    await scrollTo(424);
    expect(mockSetOptions).toHaveBeenLastCalledWith({ headerTitleStyle: { color: Gallery.ink } });
    await scrollTo(-116);
    expect(mockSetOptions).toHaveBeenLastCalledWith({ headerTitleStyle: { color: "transparent" } });
  } finally {
    scrollRef.mockRestore();
    measure.mockRestore();
  }
});

it("resets the gallery when a shared photo is removed and hides it when the session becomes unavailable", async () => {
  const view = await render(<ArtworkScreen kind="visit" postId="post-a" itemId="art-a" />);
  await fireEvent.press(screen.getByRole("button", { name: "Show photo 2" }));
  artwork = { ...artwork, photos: [media("selected-a")] };
  await view.rerender(<ArtworkScreen kind="visit" postId="post-a" itemId="art-a" />);
  expect(screen.queryByText("1 / 1")).toBeNull();
  expect(screen.queryByRole("image", { name: "Starry Night, photo 2" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Show photo 2" })).toBeNull();
  expect(screen.getByRole("image", { name: "Starry Night, photo 1" })).toBeOnTheScreen();
  mockSession = { ...mockSession, key: "new-account", status: "loading" };
  await view.rerender(<ArtworkScreen kind="visit" postId="post-a" itemId="art-a" />);
  expect(screen.queryByText("Vincent van Gogh")).toBeNull();
  expect(screen.queryByRole("button", { name: "Show photo 2" })).toBeNull();
});

it("does not replace an empty shared-photo selection with another artwork image", async () => {
  artwork = { ...artwork, photos: [] };
  await render(<ArtworkScreen kind="visit" postId="post-a" itemId="art-a" />);
  expect(screen.getByText("No photos shared for this artwork.")).toBeOnTheScreen();
  expect(screen.queryByRole("image", { name: "Starry Night, photo 1" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Show photo 2" })).toBeNull();
});

it("respects a live Reduce Motion change when navigating shared photos", async () => {
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(false);
  jest
    .spyOn(AccessibilityInfo, "addEventListener")
    .mockImplementation((event, listener) => DeviceEventEmitter.addListener(event, listener));
  const scroll = jest.spyOn(ScrollView.prototype, "scrollTo");
  try {
    await render(<ArtworkScreen kind="visit" postId="post-a" itemId="art-a" />);
    await act(() => DeviceEventEmitter.emit("reduceMotionChanged", true));
    await fireEvent.press(screen.getByRole("button", { name: "Show photo 2" }));
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ animated: false }));
    scroll.mockClear();
    await act(() => DeviceEventEmitter.emit("reduceMotionChanged", false));
    await fireEvent.press(screen.getByRole("button", { name: "Show photo 1" }));
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ animated: true }));
    await screen.unmount();
  } finally {
    jest.restoreAllMocks();
  }
});

it("opens full photos from a public wall instead of reusing its cropped preview", async () => {
  const wallPhoto = (photoLocalId: string) => ({
    ...media(photoLocalId),
    reference: { kind: "wallItem", itemId: "wall-item", photoLocalId },
  });
  const full = wallPhoto("original");
  mockQuery.mockImplementation((query, args) => ({
    data:
      args !== "skip" && getFunctionName(query) === "walls:getArtwork"
        ? {
            ...artwork,
            profileId: "owner",
            layout: { frame: "gilt" },
            artwork: { ...artwork.artwork, media: { ...full, reference: { ...full.reference, variant: "crop" } } },
            photos: [full, wallPhoto("shared-detail")],
          }
        : undefined,
    refresh: jest.fn(),
  }));
  await render(<ArtworkScreen kind="wall" itemId="wall-item" />);
  const original = screen.getByRole("image", { name: "Starry Night, photo 1" });
  expect(new URL(original.props.source.uri).searchParams.get("variant")).toBeNull();
  expect(new URL(original.props.source.uri).searchParams.get("photoLocalId")).toBe("original");
  await fireEvent.press(screen.getByRole("button", { name: "Show photo 2" }));
  expect(screen.getByRole("button", { name: "Show photo 2" })).toBeSelected();
});

it("shows shared photos at full size and their feed copies in the thumbnail strip", async () => {
  artwork = { ...artwork, photos: [{ ...media("selected-a"), feedSize: true }, media("selected-b")] };
  await render(<ArtworkScreen kind="visit" postId="post-a" itemId="art-a" />);
  // The strip hides its thumbnails from VoiceOver behind each "Show photo" button.
  const size = (name: string) =>
    new URL(screen.getByRole("image", { name, includeHiddenElements: true }).props.source.uri).searchParams.get("size");
  expect(size("Starry Night, photo 1")).toBeNull();
  expect(size("Starry Night, thumbnail 1")).toBe("feed");
  expect(size("Starry Night, thumbnail 2")).toBeNull();
});

it("keeps the artwork's color and distinct labels for a failed photo and thumbnail", async () => {
  await render(<ArtworkScreen kind="visit" postId="post-a" itemId="art-a" />);
  for (const label of ["Starry Night, photo 1", "Starry Night, thumbnail 1"]) {
    await fireEvent(screen.getByRole("image", { name: label, includeHiddenElements: true }), "error");
    expect(screen.getByRole("image", { name: `${label}: image unavailable`, includeHiddenElements: true })).toHaveStyle(
      {
        backgroundColor: placeholderTone("Starry Night").ground,
      },
    );
  }
});

it("sizes shared photos like a scan's picture and keeps the thumbnails just below them", async () => {
  artwork = {
    ...artwork,
    photos: [
      { ...media("landscape"), width: 3000, height: 1000 },
      { ...media("portrait"), width: 800, height: 1200 },
    ],
  };
  await render(<ArtworkScreen kind="visit" postId="post-a" itemId="art-a" />);
  const { width, height, fontScale } = Dimensions.get("window");
  expect(screen.getByLabelText("Photo thumbnails")).toBeOnTheScreen();
  expect(screen.getByLabelText("Artwork photos")).toHaveStyle({ height: (width - 40) / 3 });
  await fireEvent.press(screen.getByRole("button", { name: "Show photo 2" }));
  // The scan card's frame height at this window's text size.
  expect(screen.getByLabelText("Artwork photos")).toHaveStyle({
    height: Math.min(360, height * (fontScale > 1.4 ? 0.25 : 0.325)),
  });
});

it("shows a shared artwork like a scan's result: details and museum, its story and the audio guide", async () => {
  const story = {
    artworkId: "starry" as never,
    docent: [{ sentence: "Van Gogh painted the view from his asylum window.", factIds: ["f1"] }],
    factSheet: [{ id: "f1", sourceUrl: "https://www.moma.org/collection/works/79802", sourceLabel: "MoMA" }],
  };
  mockEnrichment.mockReturnValue({
    docent: story.docent,
    docentWriting: false,
    docentGeneration: 0,
    factSheet: story.factSheet,
    narrationAvailable: true,
    narrationFacts: story.factSheet,
    narrationWriting: false,
    narrationOpening: "The Starry Night",
    rightsStatus: "public_domain",
  });
  mockQuery.mockImplementation((query, args) => ({
    data:
      args !== "skip" && getFunctionName(query) === "walls:getArtwork"
        ? {
            ...artwork,
            artwork: { ...artwork.artwork, institution: "The Museum of Modern Art" },
            profileId: "owner",
            layout: { frame: "gilt" },
            enrichment: story,
          }
        : undefined,
    refresh: jest.fn(),
  }));
  await render(<ArtworkScreen kind="wall" itemId="wall-item" />);
  expect(screen.getByRole("header", { name: "Starry Night" })).toBeOnTheScreen();
  expect(screen.getByText("Vincent van Gogh · 1889")).toBeOnTheScreen();
  expect(screen.getByText("Oil on canvas")).toBeOnTheScreen();
  expect(screen.getByText("The Museum of Modern Art")).toBeOnTheScreen();
  expect(screen.getByRole("header", { name: "About this work" })).toBeOnTheScreen();
  expect(screen.getByText(story.docent[0].sentence)).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Play audio guide" })).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Report description" })).toBeOnTheScreen();
});

it("starts the written story for a shared catalog work that has none, and offers its audio guide", async () => {
  const story = { artworkId: "starry" as never, docent: [], factSheet: [] };
  mockEnrichment.mockReturnValue({
    docentWriting: false,
    docentGeneration: 0,
    narrationWriting: false,
    narrationAvailable: true,
    narrationOpening: "The Starry Night",
    rightsStatus: "public_domain",
  });
  mockQuery.mockImplementation((query, args) => ({
    data:
      args !== "skip" && getFunctionName(query) === "sharedVisits:getArtwork"
        ? { ...artwork, enrichment: story }
        : null,
    refresh: jest.fn(),
  }));
  await render(<ArtworkScreen kind="visit" postId="post-a" itemId="art-a" />);
  await act(async () => {});
  expect(mockResearch).toHaveBeenCalledTimes(1);
  expect(mockResearch).toHaveBeenCalledWith({ artworkId: "starry" });
  expect(screen.getByRole("header", { name: "About this work" })).toBeOnTheScreen();
  expect(screen.getByLabelText("Loading artwork information…")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Play audio guide" })).toBeOnTheScreen();
});
