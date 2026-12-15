import { act, fireEvent, render, screen } from "@testing-library/react-native";

import type { Id } from "../../../convex/_generated/dataModel";
import { CatalogArtworkScreen } from "./catalog-artwork-screen";

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockResearch = jest.fn();
let mockOffline = false;
let mockDeviceError: Error | undefined;
const mockRetryDevice = jest.fn();
let mockArtwork: unknown;
let mockEnrichment: unknown;
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, back: mockBack }) }));
jest.mock("@/hooks/use-screen-active", () => ({ useScreenActive: () => true }));
jest.mock("@/lib/ui/toast", () => ({ showErrorToast: jest.fn() }));
jest.mock("convex/react", () => ({ ...jest.requireActual("convex/react"), useMutation: () => mockResearch }));
jest.mock("@/lib/audio/use-listening");
jest.mock("@/lib/audio/use-cached-narration-duration", () => ({ useCachedNarrationDuration: () => undefined }));
jest.mock("@/lib/catalog/use-catalog-ready", () => ({
  useCatalogReady: () => ({
    ready: !mockDeviceError,
    offline: mockOffline,
    error: mockDeviceError,
    retry: mockRetryDevice,
    scope: "catalog",
  }),
}));
jest.mock("@/lib/use-artwork-enrichment", () => ({ useArtworkEnrichment: () => mockEnrichment }));
jest.mock("@/lib/social/use-social-query", () => ({
  useSocialQuery: (_query: never, args: unknown) =>
    args === "skip"
      ? { data: undefined, loading: false, refresh: jest.fn() }
      : { data: mockArtwork, loading: mockArtwork === undefined, refresh: jest.fn() },
}));

const artworkId = "wheat" as Id<"artworks">;
const wheat = {
  artworkId,
  title: "Stacks of Wheat (End of Summer)",
  artist: "Claude Monet",
  artistId: "monet",
  date: "1890–91",
  medium: "Oil on canvas",
  institution: "Art Institute of Chicago",
  thumbnailUrl: "https://commons.wikimedia.org/wiki/Special:FilePath/Stacks.jpg?width=330",
};
const told = {
  docentGeneration: 0,
  docent: [{ sentence: "Monet painted about 25 views of the wheat stacks.", factIds: ["f1"] }],
  docentWriting: false,
  factSheet: [{ id: "f1", sourceUrl: "https://www.artic.edu/artworks/64818", sourceLabel: "Art Institute of Chicago" }],
  narrationFacts: [
    { id: "f1", sourceUrl: "https://www.artic.edu/artworks/64818", sourceLabel: "Art Institute of Chicago" },
  ],
  narrationWriting: false,
  narrationAvailable: true,
  narrationOpening: "Stacks of Wheat",
  rightsStatus: "public_domain",
};

beforeEach(() => {
  mockPush.mockClear();
  mockBack.mockClear();
  mockResearch.mockReset().mockResolvedValue(true);
  mockOffline = false;
  mockDeviceError = undefined;
  mockRetryDevice.mockClear();
  mockArtwork = wheat;
  mockEnrichment = told;
});

it("shows a catalog work like a scan's result: picture, details, its story and the audio guide", async () => {
  await render(<CatalogArtworkScreen artworkId={artworkId} />);
  expect(screen.getByLabelText("Stacks of Wheat (End of Summer) by Claude Monet")).toHaveProp("source", [
    { uri: "https://commons.wikimedia.org/wiki/Special:FilePath/Stacks.jpg?width=1280" },
  ]);
  for (const text of [
    "Stacks of Wheat (End of Summer)",
    "Oil on canvas",
    "Art Institute of Chicago",
    "About this work",
  ]) {
    expect(screen.getAllByText(text).length).toBeGreaterThan(0);
  }
  expect(screen.getByText(told.docent[0].sentence)).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Play audio guide" })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("link", { name: "Claude Monet" }));
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/artist/[artistId]", params: { artistId: "monet" } });
  expect(mockResearch).not.toHaveBeenCalled();
});

it("researches a work nobody has scanned once, showing loading lines until the run reports", async () => {
  mockEnrichment = { ...told, docent: undefined, factSheet: undefined, narrationFacts: undefined };
  const view = await render(<CatalogArtworkScreen artworkId={artworkId} />);
  await act(async () => {});
  expect(mockResearch).toHaveBeenCalledTimes(1);
  expect(mockResearch).toHaveBeenCalledWith({ artworkId });
  expect(screen.queryByText("Background information isn’t available for this work.")).toBeNull();
  // The audio guide waits for a play; only the written story is researched on open.
  expect(screen.getByRole("button", { name: "Play audio guide" })).toBeOnTheScreen();

  // The run claims the work, then ends without finding sources, so nothing more can be researched.
  mockEnrichment = { ...(mockEnrichment as object), docentWriting: true, docentGeneration: 1 };
  await view.rerender(<CatalogArtworkScreen artworkId={artworkId} />);
  mockEnrichment = {
    ...(mockEnrichment as object),
    docentWriting: false,
    docentStatus: "unavailable",
    narrationAvailable: false,
  };
  await view.rerender(<CatalogArtworkScreen artworkId={artworkId} />);
  expect(screen.getByText("Background information isn’t available for this work.")).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(mockResearch).toHaveBeenCalledTimes(1);
});

it("shows loading lines, not that nothing is available, until the work loads and its first research ask answers", async () => {
  let resolveResearch!: (started: boolean) => void;
  mockResearch.mockImplementationOnce(() => new Promise<boolean>((resolve) => (resolveResearch = resolve)));
  mockEnrichment = undefined;
  const view = await render(<CatalogArtworkScreen artworkId={artworkId} />);
  expect(screen.getByLabelText("Loading artwork information…")).toBeOnTheScreen();
  mockEnrichment = { ...told, docent: undefined, factSheet: undefined, narrationFacts: undefined };
  await view.rerender(<CatalogArtworkScreen artworkId={artworkId} />);
  expect(mockResearch).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText("Loading artwork information…")).toBeOnTheScreen();
  expect(screen.queryByText("Background information isn’t available for this work.")).toBeNull();
  await act(async () => resolveResearch(false));
  expect(screen.getByText("Background information isn’t available for this work.")).toBeOnTheScreen();
});

it("offers Try again when a run ends without its story, and researches again from it", async () => {
  mockEnrichment = { ...told, docent: undefined, factSheet: undefined, narrationFacts: undefined };
  const view = await render(<CatalogArtworkScreen artworkId={artworkId} />);
  await act(async () => {});
  mockEnrichment = { ...(mockEnrichment as object), docentWriting: true, docentGeneration: 1 };
  await view.rerender(<CatalogArtworkScreen artworkId={artworkId} />);
  // The backend failed the run, or released its claim once it went stale.
  mockEnrichment = { ...(mockEnrichment as object), docentWriting: false, docentStatus: "failed" };
  await view.rerender(<CatalogArtworkScreen artworkId={artworkId} />);
  expect(screen.getByText("Couldn’t load background information for this work.")).toBeOnTheScreen();
  expect(mockResearch).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(mockResearch).toHaveBeenCalledTimes(2);
  expect(mockResearch).toHaveBeenLastCalledWith({ artworkId, retry: true });
  expect(screen.getByLabelText("Loading artwork information…")).toBeOnTheScreen();
});

it.each(["before", "after"])(
  "finishes loading when an empty run completes %s the research response, without a writing update",
  async (order) => {
    let resolveResearch!: (started: boolean) => void;
    mockResearch.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveResearch = resolve;
        }),
    );
    mockEnrichment = { ...told, docent: undefined, factSheet: undefined, narrationFacts: undefined };
    const view = await render(<CatalogArtworkScreen artworkId={artworkId} />);
    if (order === "after") await act(async () => resolveResearch(true));
    mockEnrichment = {
      ...(mockEnrichment as object),
      docentGeneration: 1,
      docentStatus: "unavailable",
      narrationAvailable: false,
    };
    await view.rerender(<CatalogArtworkScreen artworkId={artworkId} />);
    if (order === "before") await act(async () => resolveResearch(true));
    expect(screen.getByText("Background information isn’t available for this work.")).toBeOnTheScreen();
    expect(screen.queryByRole("progressbar", { name: "Loading artwork information…" })).toBeNull();
    expect(mockResearch).toHaveBeenCalledTimes(1);
  },
);

it("says when a work has no public-domain picture or is no longer in the catalog", async () => {
  mockArtwork = { ...wheat, thumbnailUrl: undefined };
  const view = await render(<CatalogArtworkScreen artworkId={artworkId} />);
  expect(screen.getByText("No public-domain image")).toBeOnTheScreen();
  mockArtwork = null;
  await view.rerender(<CatalogArtworkScreen artworkId={artworkId} />);
  expect(screen.getByText("Artwork unavailable.")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Go back" }));
  expect(mockBack).toHaveBeenCalled();
});

it("keeps a loaded answer through a dropped connection and says the phone is offline only before one arrives", async () => {
  mockOffline = true;
  const view = await render(<CatalogArtworkScreen artworkId={artworkId} />);
  expect(screen.getByLabelText("Stacks of Wheat (End of Summer) by Claude Monet")).toBeOnTheScreen();
  expect(screen.queryByText("You’re offline.")).toBeNull();
  mockArtwork = null;
  await view.rerender(<CatalogArtworkScreen artworkId={artworkId} />);
  expect(screen.getByText("Artwork unavailable.")).toBeOnTheScreen();
  mockArtwork = undefined;
  await view.rerender(<CatalogArtworkScreen artworkId={artworkId} />);
  expect(screen.getByText("You’re offline.")).toBeOnTheScreen();
});

it("offers Try again when the device check fails, and checks the device again from it", async () => {
  mockDeviceError = new Error("device_banned");
  await render(<CatalogArtworkScreen artworkId={artworkId} />);
  expect(screen.getByText("Couldn’t load this artwork.")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(mockRetryDevice).toHaveBeenCalledTimes(1);
});
