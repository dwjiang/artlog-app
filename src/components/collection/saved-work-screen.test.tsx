import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import {
  AccessibilityInfo,
  DeviceEventEmitter,
  Image,
  ScrollView,
  Text,
  type HostInstance,
  type TextInstance,
} from "react-native";

import { Gallery } from "@/constants/theme";
import { editArtworkPhoto, linkArtworkVisit } from "@/db/repos/artwork-album";
import { addArtworkPhoto } from "@/db/repos/artwork-album.testing";
import { editSavedWork, insertSavedWork } from "@/db/repos/saved-works";
import { getSetting, setSetting } from "@/db/repos/settings";
import { upsertVisit } from "@/db/repos/visits";
import type { SavedWork, Visit } from "@/db/schema";
import { getLocalOwner } from "@/lib/account/owner-store";
import { privateWallKey } from "@/lib/wall/local-wall-repository";
import type { WallDraft } from "@/lib/wall/wall-layout";
import { wallPieceBounds } from "@/shared/wall/arrangement";
import { WALL_LABEL_GAP } from "@/shared/wall/spacing";
import { startingFrame } from "@/shared/wall/starting-frame";

import type { Id } from "../../../convex/_generated/dataModel";
import { ArtworkEncounterList } from "./artwork-encounters";
import { SavedWorkScreen } from "./saved-work-screen";

jest.mock("expo-network", () => ({ useNetworkState: () => ({ isConnected: true, isInternetReachable: true }) }));
jest.mock("@/lib/audio/use-listening");
jest.mock("@/hooks/use-screen-active", () => ({ useScreenActive: () => true }));
jest.mock("@/lib/audio/use-cached-narration-duration", () => ({
  useCachedNarrationDuration: () => undefined,
}));

// Left undefined, the screen reads and saves the wall stored in the test database.
let mockWall: Partial<ReturnType<typeof import("@/lib/wall/use-collection-wall").useCollectionWall>> | undefined;
jest.mock("@/lib/wall/use-collection-wall", () => ({
  useCollectionWall: (works: SavedWork[]) =>
    mockWall
      ? { frameOf: () => "oak", ...mockWall }
      : jest.requireActual("@/lib/wall/use-collection-wall").useCollectionWall(works),
}));
jest.mock("@/lib/collection/pending-removals", () => ({
  scheduleRemoval: jest.fn(),
}));
const mockBack = jest.fn();
const mockPush = jest.fn();
const mockSetOptions = jest.fn();
const mockAuth = { isAuthenticated: true };
let client: ConvexReactClient;
const results = new Map<string, unknown>();
const listeners = new Set<() => void>();

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("@/lib/files/photos", () => ({
  captureFileUri: (path: string) => `file:///documents/${path}`,
}));
let mockFocus: (() => void) | undefined;
jest.mock("expo-router", () => ({
  Stack: jest.requireActual("@/components/stack-toolbar-mock").mockStack,
  useFocusEffect: (effect: () => void) => {
    mockFocus = effect;
  },
  useRouter: () => ({ back: mockBack, push: mockPush }),
  useNavigation: () => ({ setOptions: mockSetOptions }),
  router: { push: (...args: unknown[]) => mockPush(...args) },
}));
jest.mock("expo-router/react-navigation", () => ({
  ...jest.requireActual("expo-router/react-navigation"),
  useHeaderHeight: () => 116,
}));
jest.mock("convex/react", () => ({
  ...jest.requireActual("convex/react"),
  useConvexAuth: () => mockAuth,
}));

const enrichment = {
  docent: [
    {
      sentence: "Monet painted this pond at Giverny in 1916.",
      factIds: ["f1"],
    },
  ],
  factSheet: [
    {
      id: "f1",
      sourceUrl: "https://www.wikidata.org/wiki/Q1",
      sourceLabel: "Wikidata",
    },
  ],
  rightsStatus: "public_domain",
};

beforeAll(async () => {
  await insertSavedWork({
    localId: "lilies",
    savedAt: new Date(2026, 8, 8, 14).getTime(),
    title: "Water Lilies",
    artist: "Claude Monet",
    date: "1916",
    medium: "Oil on canvas",
    institution: "Musée d'Orsay",
    venueName: "Metropolitan Museum of Art",
    gallery: "Gallery 819",
    artworkId: "artwork-1" as Id<"artworks">,
    photoPath: "photos/lilies.jpg",
    cropPath: "crops/lilies.jpg",
  });
  await insertSavedWork({
    localId: "plain",
    savedAt: new Date(2026, 8, 9).getTime(),
    title: "Untitled",
    artist: "Unknown",
    cropPath: "crops/plain.jpg",
  });
  await insertSavedWork({
    localId: "synced",
    savedAt: new Date(2026, 8, 10).getTime(),
    title: "Haystacks",
    artist: "Claude Monet",
    cropPath: "crops/synced.jpg",
    syncedAt: 1,
    syncedBy: "device-1" as Id<"devices">,
  });
});

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(false);
  jest
    .spyOn(AccessibilityInfo, "addEventListener")
    .mockImplementation((event, listener) => DeviceEventEmitter.addListener(event, listener));
  mockWall = { pieces: [], signedIn: false };
  mockAuth.isAuthenticated = true;
  results.clear();
  listeners.clear();
  results.set("devices:me", {
    deviceId: "device-1",
    attested: false,
    trustWeight: 1,
  });
  results.set("artworks:enrichment", enrichment);
  client = new ConvexReactClient("https://test.convex.cloud", {
    logger: false,
  });
  jest.spyOn(client, "watchQuery").mockImplementation((...[query]: Parameters<ConvexReactClient["watchQuery"]>) => ({
    localQueryResult: () => {
      const result = results.get(getFunctionName(query));
      if (result instanceof Error) throw result;
      return result;
    },
    onUpdate: (callback) => {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
    localQueryLogs: () => undefined,
    journal: () => undefined,
  }));
});
afterEach(async () => {
  await client.close();
  jest.restoreAllMocks();
});

function detail(savedId: string) {
  return (
    <ConvexProvider client={client}>
      <SavedWorkScreen savedId={savedId} />
    </ConvexProvider>
  );
}

it("names the artwork in the bar only while its title is scrolled under the bar", async () => {
  // Native layout puts the title 400–440 pt down the scroll content.
  const nativeScroll = {} as HostInstance;
  jest.spyOn(ScrollView.prototype, "getNativeScrollRef").mockReturnValue(nativeScroll);
  jest.spyOn(Text.prototype as TextInstance, "measureLayout").mockImplementation((relativeTo, onSuccess) => {
    if (relativeTo === nativeScroll) onSuccess(20, 400, 362, 40);
  });
  await render(detail("lilies"));
  const title = await screen.findByRole("header", { name: "Water Lilies" });
  await fireEvent(title, "layout", { nativeEvent: { layout: { x: 0, y: 0, width: 362, height: 40 } } });
  const scrollTo = (y: number) => fireEvent.scroll(title, { nativeEvent: { contentOffset: { x: 0, y } } });
  await scrollTo(-116);
  await scrollTo(323);
  expect(mockSetOptions).toHaveBeenCalledWith({ title: "Water Lilies" });
  expect(mockSetOptions).not.toHaveBeenCalledWith({ headerTitleStyle: expect.anything() });
  await scrollTo(324);
  expect(mockSetOptions).toHaveBeenLastCalledWith({ headerTitleStyle: { color: Gallery.ink } });
  await scrollTo(-116);
  expect(mockSetOptions).toHaveBeenLastCalledWith({ headerTitleStyle: { color: "transparent" } });
  expect(mockSetOptions.mock.calls.filter(([options]) => options.headerTitleStyle)).toHaveLength(2);
});

it("keeps a full wall from taking another artwork", async () => {
  const items = Array.from({ length: 100 }, (_, index) => ({
    placementId: `other-${index}`,
    saveLocalId: `other-${index}`,
    layout: {
      x: 0.1,
      y: 0.1,
      width: 0.2,
      layer: index,
      frame: "gilt" as const,
    },
  }));
  const setLayoutDraft = jest.fn();
  mockWall = {
    signedIn: true,
    pieces: [],
    draft: { color: "#45524B", items },
    repository: { setLayoutDraft } as never,
    setError: jest.fn(),
  };
  await render(detail("synced"));
  const toggle = await screen.findByRole("switch", { name: "On your wall" });
  expect(toggle).toBeDisabled();
  expect(screen.getByText(/Your wall holds 100 artworks/)).toBeOnTheScreen();
  await fireEvent.press(toggle);
  expect(setLayoutDraft).not.toHaveBeenCalled();
});

it("holds the wall switch until another screen’s wall change is saved", async () => {
  mockWall = { signedIn: true, pieces: [], draft: { color: "#45524B", items: [] }, saving: true };
  await render(detail("synced"));
  expect(await screen.findByRole("switch", { name: "On your wall" })).toBeDisabled();
  expect(screen.getByLabelText("Saving wall changes…")).toBeOnTheScreen();
});

it("re-reads the wall on returning to the artwork, since Wall Display saves through its own repository", async () => {
  const refresh = jest.fn().mockResolvedValue(undefined);
  mockWall = {
    signedIn: true,
    pieces: [],
    draft: { color: "#45524B", items: [] },
    repository: { getSnapshot: () => ({ acknowledged: { items: [] } }) } as never,
    refresh,
  };
  await render(detail("synced"));
  await screen.findByRole("switch", { name: "On your wall" });
  await act(() => mockFocus?.());
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("names a wall changed on another device and offers to discard the unsaved change", async () => {
  const draft = { color: "#45524B", items: [] };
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
      publishLayout: jest.fn().mockRejectedValue(new ConvexError({ code: "conflict" })),
      discardDrafts,
    } as never,
    setError,
  };
  const view = await render(detail("synced"));
  await fireEvent.press(await screen.findByRole("switch", { name: "On your wall" }));
  await view.rerender(detail("synced"));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Your wall changed on another device. Retry saving to keep your edits, or discard them to use the latest wall.",
  );
  expect(screen.getByRole("button", { name: "Retry" })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Discard unsaved change" }));
  expect(discardDrafts).toHaveBeenCalledTimes(1);
  expect(setError).toHaveBeenLastCalledWith(undefined);
});

it("hangs an available album photo after the original photo was removed, but never a wall label on its own", async () => {
  await insertSavedWork({
    localId: "replacement-work",
    title: "Study",
    artist: "",
    savedAt: 1,
    photoPath: "original.jpg",
    syncedAt: 1,
    syncedBy: "device-1" as Id<"devices">,
  });
  editArtworkPhoto("replacement-work", { deletedAt: 2 });
  addArtworkPhoto({
    localId: "replacement-photo",
    savedLocalId: "replacement-work",
    path: "replacement.jpg",
    kind: "full",
    capturedAt: 3,
  });
  const setLayoutDraft = jest.fn();
  const publishLayout = jest.fn().mockResolvedValue(undefined);
  mockWall = {
    signedIn: true,
    pieces: [],
    draft: { color: "#45524B", items: [] },
    repository: { setLayoutDraft, publishLayout } as never,
    setError: jest.fn(),
  };
  await render(detail("replacement-work"));
  await fireEvent.press(await screen.findByRole("switch", { name: "On your wall" }));
  expect(setLayoutDraft).toHaveBeenCalledWith(
    expect.objectContaining({
      items: [
        expect.objectContaining({
          saveLocalId: "replacement-work",
          photoLocalId: "replacement-photo",
          // The frame its scan was shown in.
          layout: expect.objectContaining({ frame: startingFrame(1) }),
        }),
      ],
    }),
  );
  expect(publishLayout).toHaveBeenCalledTimes(1);

  // The wall is public, so its catalog image shows until the owner picks the label.
  await act(() => editArtworkPhoto("replacement-photo", { kind: "label" }));
  await fireEvent.press(screen.getByRole("switch", { name: "On your wall" }));
  expect(setLayoutDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({
      items: [expect.objectContaining({ saveLocalId: "replacement-work", photoLocalId: undefined })],
    }),
  );
  expect(publishLayout).toHaveBeenCalledTimes(2);
});

it("lets a signed-out owner hang an artwork before it syncs", async () => {
  await insertSavedWork({ localId: "unsynced-work", title: "Sketch", artist: "", savedAt: 1 });
  const setLayoutDraft = jest.fn();
  const publishLayout = jest.fn().mockResolvedValue(undefined);
  mockWall = {
    signedIn: false,
    pieces: [],
    draft: { color: "#45524B", items: [] },
    repository: { setLayoutDraft, publishLayout } as never,
    setError: jest.fn(),
  };
  await render(detail("unsynced-work"));
  const toggle = await screen.findByRole("switch", { name: "On your wall" });
  expect(toggle).toBeEnabled();
  expect(screen.queryByText(/Waiting to sync/)).toBeNull();
  await fireEvent.press(toggle);
  expect(setLayoutDraft).toHaveBeenCalledWith(
    expect.objectContaining({ items: [expect.objectContaining({ saveLocalId: "unsynced-work" })] }),
  );
  expect(publishLayout).toHaveBeenCalledTimes(1);
});

it("hangs an artwork clear of the rest of a signed-out wall, on a layer of its own", async () => {
  // Portrait crops reach further down the wall than the square an unmeasured artwork is taken for.
  const portrait = 0.5;
  jest.spyOn(Image, "getSize").mockImplementation(async () => ({ width: 100 * portrait, height: 100 }));
  for (const localId of ["hung-left", "hung-right", "next-work"]) {
    await insertSavedWork({ localId, title: localId, artist: "", savedAt: 1, cropPath: `crops/${localId}.jpg` });
  }
  const left = { x: 0.05, y: 0.06, width: 0.52, layer: 1, frame: "black" as const };
  const key = privateWallKey(getLocalOwner());
  const hung: WallDraft = {
    color: "#45524B",
    items: [
      // Its artwork was deleted, so the wall is read without it and layer 0 is free.
      { placementId: "gone", saveLocalId: "deleted-work", layout: { ...left, layer: 0 } },
      { placementId: "left", saveLocalId: "hung-left", layout: left },
      { placementId: "right", saveLocalId: "hung-right", layout: { ...left, x: 0.62, width: 0.3, layer: 2 } },
    ],
  };
  await setSetting(key, JSON.stringify(hung));
  mockWall = undefined;
  await render(detail("next-work"));
  await fireEvent.press(await screen.findByRole("switch", { name: "On your wall" }));
  await waitFor(async () => expect(await getSetting(key)).toContain("next-work"));
  const { items } = JSON.parse((await getSetting(key))!) as WallDraft;
  expect(items.map((item) => [item.saveLocalId, item.layout.layer])).toEqual([
    ["hung-left", 0],
    ["hung-right", 1],
    ["next-work", 2],
  ]);
  const artwork = {
    title: "",
    artist: "",
    media: { kind: "placeholder" as const, width: 1 as const, height: 1 as const },
  };
  const above = wallPieceBounds({ localId: "left", artwork, layout: left, cropAspectRatio: portrait }, 390);
  expect(items[2].layout.y).toBeCloseTo(above.y + above.height + WALL_LABEL_GAP);
});

it("lets a signed-in owner take an artwork off the wall while a details edit waits to sync", async () => {
  await insertSavedWork({
    localId: "edited-work",
    title: "Study",
    artist: "",
    savedAt: 1,
    syncedAt: 1,
    syncedBy: "device-1" as Id<"devices">,
  });
  editSavedWork("edited-work", { title: "Study in Blue", artist: "", date: null, medium: null });
  const setLayoutDraft = jest.fn();
  const publishLayout = jest.fn().mockResolvedValue(undefined);
  mockWall = {
    signedIn: true,
    pieces: [],
    draft: {
      color: "#45524B",
      items: [
        {
          placementId: "edited-placement",
          saveLocalId: "edited-work",
          layout: { x: 0.1, y: 0.1, width: 0.2, layer: 0, frame: "gilt" },
        },
      ],
    },
    repository: { setLayoutDraft, publishLayout } as never,
    setError: jest.fn(),
  };
  await render(detail("edited-work"));
  const toggle = await screen.findByRole("switch", { name: "On your wall" });
  expect(toggle).toBeEnabled();
  expect(screen.queryByText(/Waiting to sync/)).toBeNull();
  await fireEvent.press(toggle);
  expect(setLayoutDraft).toHaveBeenCalledWith(expect.objectContaining({ items: [] }));
  expect(publishLayout).toHaveBeenCalledTimes(1);
});

it("waits for a signed-in owner's artwork to reach the account before it can hang", async () => {
  await insertSavedWork({ localId: "never-synced", title: "Sketch", artist: "", savedAt: 1 });
  const setLayoutDraft = jest.fn();
  mockWall = {
    signedIn: true,
    pieces: [],
    draft: { color: "#45524B", items: [] },
    repository: { setLayoutDraft } as never,
    setError: jest.fn(),
  };
  await render(detail("never-synced"));
  const toggle = await screen.findByRole("switch", { name: "On your wall" });
  expect(toggle).toBeDisabled();
  expect(screen.getByText(/Waiting to sync before this artwork can appear on your public wall/)).toBeOnTheScreen();
  await fireEvent.press(toggle);
  expect(setLayoutDraft).not.toHaveBeenCalled();
});

it("shows the photo on this device for a hung work rather than its published media", async () => {
  mockWall = {
    signedIn: true,
    pieces: [
      {
        localId: "lilies",
        layout: { x: 0.1, y: 0.2, width: 0.4, layer: 0, frame: "gilt" },
        artwork: {
          title: "Water Lilies",
          artist: "Claude Monet",
          media: {
            kind: "catalog",
            url: "https://cdn.example/lilies.jpg",
            sourceUrl: "https://cdn.example",
            rights: "public_domain",
            width: 4,
            height: 3,
          },
        },
      },
    ],
  };
  await render(detail("lilies"));
  expect((await screen.findByLabelText("full photo 1 of Water Lilies")).props.source).toEqual([
    { uri: "file:///documents/crops/lilies.jpg" },
  ]);
});

it("renders the artwork enrichment when the backend has it", async () => {
  await render(detail("lilies"));
  expect(await screen.findByText("About this work")).toBeOnTheScreen();
  expect(screen.getByText("Monet painted this pond at Giverny in 1916.")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "1 source" }));
  expect(screen.getByRole("link", { name: "Wikidata" })).toBeOnTheScreen();
  expect(client.watchQuery).toHaveBeenCalledWith(expect.anything(), { artworkId: "artwork-1" }, {});
  expect(screen.queryByText("Audio guide transcript")).toBeNull();
});

it("shows the audio guide transcript and its sources once the narration exists", async () => {
  results.set("artworks:enrichment", {
    rightsStatus: "public_domain",
    narrationFacts: [{ id: "f2", sourceUrl: "https://museum.example/lilies", sourceLabel: "Test Museum" }],
    narration: [
      { sentence: "Step back and let the pond fill your view.", factIds: [] },
      { sentence: "Monet grew these lilies in his garden at Giverny.", factIds: ["f2"] },
    ],
  });
  await render(detail("lilies"));
  expect(await screen.findByText("Audio guide transcript")).toBeOnTheScreen();
  expect(screen.getByText("Monet grew these lilies in his garden at Giverny.")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "1 source" }));
  expect(screen.getByRole("link", { name: "Test Museum" })).toBeOnTheScreen();
  expect(screen.queryByText("About this work")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Report transcript" }));
  expect(mockPush).toHaveBeenLastCalledWith({
    pathname: "/report",
    params: { kind: "transcript", id: "artwork-1" },
  });
});

it("reports the description, and keeps each section and its heading while a new version is written", async () => {
  await render(detail("lilies"));
  await fireEvent.press(await screen.findByRole("button", { name: "Report description" }));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: "/report", params: { kind: "docent", id: "artwork-1" } });
  results.set("artworks:enrichment", {
    rightsStatus: "public_domain",
    docentWriting: true,
    narrationWriting: true,
  });
  await render(detail("lilies"));
  expect(await screen.findByText("About this work")).toBeOnTheScreen();
  expect(screen.getByText("Audio guide transcript")).toBeOnTheScreen();
  expect(screen.getByLabelText("Writing the transcript…")).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: /^Report/ })).toBeNull();
});

it("starts the written story for a saved work that has none, showing loading lines while it is written", async () => {
  const research = jest.spyOn(client, "mutation").mockResolvedValue(true);
  results.set("artworks:enrichment", { rightsStatus: "public_domain", docentGeneration: 0, docentWriting: false });
  await render(detail("lilies"));
  expect(await screen.findByText("About this work")).toBeOnTheScreen();
  expect(screen.getByLabelText("Loading artwork information…")).toBeOnTheScreen();
  expect(research).toHaveBeenCalledTimes(1);
  expect(getFunctionName(research.mock.calls[0][0])).toBe("artworks:research");
  expect(research.mock.calls[0][1]).toEqual({ artworkId: "artwork-1" });
});

it("offers Try again when the saved work's story run ends without one, and starts it again", async () => {
  const research = jest.spyOn(client, "mutation").mockResolvedValue(true);
  results.set("artworks:enrichment", {
    rightsStatus: "public_domain",
    docentGeneration: 1,
    docentWriting: true,
    narrationAvailable: true,
  });
  await render(detail("lilies"));
  expect(await screen.findByLabelText("Loading artwork information…")).toBeOnTheScreen();
  await act(() => {
    results.set("artworks:enrichment", {
      rightsStatus: "public_domain",
      docentGeneration: 1,
      docentWriting: false,
      docentStatus: "failed",
      narrationAvailable: true,
    });
    for (const listener of listeners) listener();
  });
  expect(screen.getByText("Couldn’t load background information for this work.")).toBeOnTheScreen();
  expect(research).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(research).toHaveBeenCalledTimes(1);
  expect(getFunctionName(research.mock.calls[0][0])).toBe("artworks:research");
  expect(research.mock.calls[0][1]).toEqual({ artworkId: "artwork-1", retry: true });
  expect(screen.getByLabelText("Loading artwork information…")).toBeOnTheScreen();
});

it("shows the private description written for a work saved from confirmed details", async () => {
  await insertSavedWork({
    localId: "confirmed",
    savedAt: new Date(2026, 8, 10).getTime(),
    title: "Water Lilies",
    artist: "Claude Monet",
    scanId: "scan-7" as Id<"scans">,
  });
  results.set("scans:get", {
    confirmed: { source: "manual", fields: { title: "Water Lilies", artist: "Claude Monet" }, confirmedAt: 1 },
    docent: enrichment.docent,
    docentStatus: "ready",
    factSheet: enrichment.factSheet,
  });
  await render(detail("confirmed"));
  expect(await screen.findByText("About this work")).toBeOnTheScreen();
  expect(screen.getByText("Monet painted this pond at Giverny in 1916.")).toBeOnTheScreen();
  expect(client.watchQuery).toHaveBeenCalledWith(expect.anything(), { scanId: "scan-7" }, {});
  await fireEvent.press(screen.getByRole("button", { name: "Report description" }));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: "/report", params: { kind: "scanDocent", id: "scan-7" } });
});

it.each([
  ["title", "The Starry Night"],
  ["artist", "Vincent van Gogh"],
  ["date", "1889"],
] as const)("hides the scan description after editing the saved %s", async (field, value) => {
  const localId = `edited-confirmed-${field}`;
  const fields = { title: "Water Lilies", artist: "Claude Monet", date: "1916", medium: "Oil on canvas" };
  await insertSavedWork({ localId, savedAt: 1, scanId: "scan-7" as Id<"scans">, ...fields });
  results.set("scans:get", {
    confirmed: { source: "manual", fields, confirmedAt: 1 },
    docent: enrichment.docent,
    docentStatus: "ready",
    factSheet: enrichment.factSheet,
  });
  const view = await render(detail(localId));
  expect(await screen.findByText(enrichment.docent[0].sentence)).toBeOnTheScreen();

  editSavedWork(localId, { ...fields, [field]: value });
  await view.unmount();
  await render(detail(localId));
  expect(await screen.findByText(new RegExp(value))).toBeOnTheScreen();
  expect(screen.queryByText(enrichment.docent[0].sentence)).toBeNull();
  expect(screen.queryByText("About this work")).toBeNull();
});

it("waits for authentication and device registration while showing the local snapshot", async () => {
  mockAuth.isAuthenticated = false;
  results.set("devices:me", null);
  const view = await render(detail("lilies"));
  expect(await screen.findByText(/Water Lilies/)).toBeOnTheScreen();
  expect(client.watchQuery).not.toHaveBeenCalled();

  mockAuth.isAuthenticated = true;
  await view.rerender(detail("lilies"));
  expect(screen.queryByText("About this work")).toBeNull();
  expect(jest.mocked(client.watchQuery).mock.calls.every(([query]) => getFunctionName(query) === "devices:me")).toBe(
    true,
  );

  await act(() => {
    results.set("devices:me", {
      deviceId: "device-1",
      attested: false,
      trustWeight: 1,
    });
    for (const listener of listeners) listener();
  });
  expect(await screen.findByText("About this work")).toBeOnTheScreen();
  mockAuth.isAuthenticated = false;
  await view.rerender(detail("lilies"));
  expect(screen.queryByText("About this work")).toBeNull();
  expect(screen.getByText(/Water Lilies/)).toBeOnTheScreen();
});

it.each(["devices:me", "artworks:enrichment"])(
  "keeps local detail usable and recovers after %s fails",
  async (query) => {
    const success = results.get(query);
    results.set(query, new ConvexError({ code: "unauthenticated" }));
    await render(detail("lilies"));
    expect(await screen.findByText(/Water Lilies/)).toBeOnTheScreen();
    expect(screen.getByLabelText("full photo 1 of Water Lilies")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "Link visit" })).toBeEnabled();

    await act(() => {
      results.set(query, success);
      for (const listener of listeners) listener();
    });
    expect(await screen.findByText("Monet painted this pond at Giverny in 1916.")).toBeOnTheScreen();
  },
);

it("keeps encounter photos specific to the selected visit and opens other encounters on the same artwork", async () => {
  const first = "00000000-0000-4000-8000-000000000071";
  const second = "00000000-0000-4000-8000-000000000072";
  for (const [localId, venueName] of [
    [first, "Orsay"],
    [second, "Met"],
  ]) {
    await upsertVisit({
      localId,
      venueId: localId as Id<"museums">,
      venueName,
      visitedOn: "2026-09-01",
      timeZone: "UTC",
    });
    linkArtworkVisit("lilies", localId);
  }
  addArtworkPhoto({
    localId: "visit-one-photo",
    savedLocalId: "lilies",
    visitLocalId: first,
    kind: "full",
    capturedAt: 1,
    path: "first-visit.jpg",
  });
  const view = await render(
    <ConvexProvider client={client}>
      <SavedWorkScreen savedId="lilies" visitId={first} />
    </ConvexProvider>,
  );
  expect(await screen.findByRole("button", { name: /View Water Lilies at Orsay/ })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: /View Water Lilies at Met/ }));
  expect(mockPush).toHaveBeenCalledWith({
    pathname: "/journal/[visitId]",
    params: { visitId: second },
  });
  await view.rerender(
    <ConvexProvider client={client}>
      <SavedWorkScreen savedId="lilies" visitId={second} />
    </ConvexProvider>,
  );
  expect(await screen.findByRole("button", { name: "Unlink from this visit" })).toBeOnTheScreen();
});

it("says how many visits to unlink only while the artwork is over the 100 that sync", async () => {
  const work = { localId: "lilies", title: "Water Lilies" } as SavedWork;
  const encounters = Array.from({ length: 101 }, (_, index) => ({
    visit: { localId: `visit-${index}`, venueName: "Orsay", visitedOn: "2026-09-01" } as Visit,
    photoCount: 0,
  }));
  const view = await render(<ArtworkEncounterList work={work} encounters={encounters} />);
  expect(screen.getByRole("alert")).toHaveTextContent("An artwork holds 100 visits. Unlink 1 to sync the rest.");
  await view.rerender(<ArtworkEncounterList work={work} encounters={encounters.slice(1)} />);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("offers visit linking from its section without a large empty-state card", async () => {
  await render(detail("plain"));
  expect(await screen.findByRole("header", { name: "Visits" })).toBeOnTheScreen();
  expect(screen.getByText("No linked visits.")).toBeOnTheScreen();
  expect(
    screen.queryByText("This artwork was saved without a visit. Link one to remember where you saw it."),
  ).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Link visit" }));
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/link-artwork", params: { savedId: "plain" } });
});
