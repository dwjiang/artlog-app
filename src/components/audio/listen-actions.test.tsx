import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { NetworkState } from "expo-network";

import { db } from "@/db/client";
import { settings } from "@/db/schema";
import type { ListeningState } from "@/lib/audio/listening-controller";
import type { ListeningTrack } from "@/lib/audio/narration";
import { reportError } from "@/lib/observability";
import { playLightHaptic } from "@/lib/ui/haptics";

import type { Id } from "../../../convex/_generated/dataModel";
import { ListenActions } from "./listen-actions";

const artworkId = "artwork-1" as Id<"artworks">;
const facts = [{ id: "f1", sourceUrl: "https://museum.example/work", sourceLabel: "Museum" }];
const opening = "This is Water Lilies by Claude Monet.";
const track: ListeningTrack = {
  work: {
    artworkId,
    title: "Water Lilies",
    artist: "Claude Monet",
    facts,
    opening,
  },
};
const mockController = {
  play: jest.fn(),
  toggle: jest.fn(),
  enqueue: jest.fn(),
  progressFor: jest.fn(),
};
const mockOpenPlayer = jest.fn();
let mockAudio: ListeningState;
let mockEnrichment:
  | {
      narrationAvailable: boolean;
      narrationFacts?: typeof facts;
      narrationResearchUpdatedAt?: number;
      narrationRenderId?: string;
    }
  | Error
  | null
  | undefined;
let mockCachedDuration: number | undefined;
let mockNetwork: Partial<NetworkState>;
let mockConnectionRetries: number;
const mockConnectionListeners = new Set<() => void>();
const mockClient = {
  connectionState: () => ({ connectionRetries: mockConnectionRetries }),
  subscribeToConnectionState(listener: () => void) {
    mockConnectionListeners.add(listener);
    return () => mockConnectionListeners.delete(listener);
  },
};
const mockStoredGuides = new Set<string>();

jest.mock("@/lib/use-device-ready", () => ({ useDeviceReady: () => true }));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));
jest.mock("@/lib/ui/haptics");
jest.mock("@/db/client");
jest.mock("expo-network", () => ({ useNetworkState: () => mockNetwork }));
jest.mock("@/lib/audio/narration-renderer", () => ({
  cachedNarrationUri: (renderId: string) =>
    mockStoredGuides.has(renderId) ? `file:///cache/narration/${renderId}.mp3` : undefined,
}));
jest.mock("convex/react", () => ({
  useConvex: () => mockClient,
  useQueries: () => ({
    enrichment:
      mockEnrichment instanceof Error
        ? mockEnrichment
        : mockEnrichment && { ...mockEnrichment, narrationOpening: opening },
  }),
}));
jest.mock("@/lib/audio/use-listening", () => ({
  useListening: () => ({ ...mockAudio, controller: mockController }),
}));
jest.mock("./mini-player", () => ({ openPlayer: () => mockOpenPlayer() }));
jest.mock("@/lib/audio/use-cached-narration-duration", () => ({
  useCachedNarrationDuration: () => mockCachedDuration,
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockController.progressFor.mockReturnValue(undefined);
  mockEnrichment = { narrationAvailable: true, narrationFacts: facts };
  mockCachedDuration = undefined;
  mockNetwork = { isConnected: true, isInternetReachable: true };
  mockConnectionRetries = 0;
  mockStoredGuides.clear();
  db.delete(settings).run();
  mockAudio = {
    queue: [],
    history: [],
    phase: "idle",
    playing: false,
    position: 0,
    duration: 0,
    availableDuration: 0,
    waiting: false,
    rate: 1,
  };
});

async function renderActions() {
  await render(<ListenActions artworkId={artworkId} title="Water Lilies" artist="Claude Monet" scanId="scan-1" />);
}

it("starts the artwork guide and opens its player from the listen row", async () => {
  await renderActions();
  expect(screen.getByText(/AI-generated voice/)).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Play audio guide" }));
  expect(mockController.play).toHaveBeenCalledWith({
    work: expect.objectContaining({
      artworkId,
      scanId: "scan-1",
      facts,
      opening,
    }),
  });
  expect(mockOpenPlayer).toHaveBeenCalledTimes(1);
});

it("holds the listen row in place, disabled, until the guide's availability is known", async () => {
  mockEnrichment = undefined;
  const view = await render(<ListenActions artworkId={artworkId} title="Water Lilies" artist="Claude Monet" />);
  expect(screen.getByRole("button", { name: "Play audio guide" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Add to queue" })).toBeDisabled();
  await fireEvent.press(screen.getByRole("button", { name: "Play audio guide" }));
  expect(mockController.play).not.toHaveBeenCalled();
  mockEnrichment = { narrationAvailable: false };
  await view.rerender(<ListenActions artworkId={artworkId} title="Water Lilies" artist="Claude Monet" />);
  expect(screen.queryByRole("button", { name: "Play audio guide" })).toBeNull();
});

it("reports a failed availability check once and leaves the listen row out", async () => {
  mockEnrichment = new Error("Server Error");
  const view = await render(<ListenActions artworkId={artworkId} title="Water Lilies" artist="Claude Monet" />);
  await view.rerender(<ListenActions artworkId={artworkId} title="Water Lilies" artist="Claude Monet" />);
  expect(screen.queryByRole("button", { name: "Play audio guide" })).toBeNull();
  expect(jest.mocked(reportError).mock.calls).toEqual([[mockEnrichment, "artwork.enrichment.load"]]);
});

it("omits the time instead of estimating when audio has not been cached", async () => {
  await renderActions();
  expect(screen.getByText("AI-generated voice")).toBeOnTheScreen();
  expect(screen.queryByText(/~|1:30/)).toBeNull();
});

it("shows the exact cached duration before anything has played this session", async () => {
  mockCachedDuration = 79.8;
  await renderActions();
  expect(screen.getByText("1:19 · AI-generated voice")).toBeOnTheScreen();
  expect(mockController.play).not.toHaveBeenCalled();
});

it("resumes the current guide and shows its remaining time", async () => {
  mockAudio = {
    ...mockAudio,
    current: track,
    phase: "ready",
    position: 40,
    duration: 120,
  };
  await renderActions();
  expect(screen.getByText("1:20 left · AI-generated voice")).toBeOnTheScreen();
  await fireEvent.press(
    screen.getByRole("button", {
      name: "Resume audio guide",
      value: { text: "1:20 left · AI-generated voice" },
    }),
  );
  expect(mockController.toggle).toHaveBeenCalledTimes(1);
  expect(mockController.play).not.toHaveBeenCalled();
  expect(mockOpenPlayer).toHaveBeenCalledTimes(1);
});

it("resumes a paused live guide whose length is not known yet, without a remaining time", async () => {
  mockAudio = { ...mockAudio, current: track, phase: "ready", position: 40, duration: 0 };
  mockController.progressFor.mockReturnValue({ position: 40, duration: 0 });
  await renderActions();
  expect(screen.getByText("AI-generated voice")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Resume audio guide" }));
  expect(mockController.toggle).toHaveBeenCalledTimes(1);
});

it("offers to resume a stopped live guide from its saved position", async () => {
  mockCachedDuration = 95;
  mockController.progressFor.mockReturnValue({ position: 40, duration: 0 });
  await renderActions();
  expect(screen.getByText("AI-generated voice")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Resume audio guide" }));
  expect(mockController.play).toHaveBeenCalledTimes(1);
});

it("resumes a saved guide with its remaining time", async () => {
  mockController.progressFor.mockReturnValue({ position: 30, duration: 90 });
  await renderActions();
  expect(screen.getByText("1:00 left · AI-generated voice")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Resume audio guide" })).toBeOnTheScreen();
});

it("starts over, rather than offering to resume, a guide saved within half a second of its end", async () => {
  mockController.progressFor.mockReturnValue({ position: 89.7, duration: 90 });
  await renderActions();
  expect(screen.getByText("1:30 · AI-generated voice")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Play audio guide" }));
  expect(mockController.play).toHaveBeenCalledTimes(1);
});

it("opens a playing guide without interrupting it", async () => {
  mockAudio = {
    ...mockAudio,
    current: track,
    phase: "ready",
    playing: true,
    duration: 120,
  };
  await renderActions();
  expect(screen.getByRole("button", { name: "Already in player" })).toBeDisabled();
  await fireEvent.press(screen.getByRole("button", { name: "Now playing" }));
  expect(mockController.toggle).not.toHaveBeenCalled();
  expect(mockOpenPlayer).toHaveBeenCalledTimes(1);
});

it("reopens generation progress without duplicating or pausing the request", async () => {
  mockAudio = { ...mockAudio, current: track, phase: "loading", preparationStage: "generating" };
  await renderActions();
  const preparing = screen.getByRole("button", {
    name: "Generating narration…",
  });
  expect(preparing).toBeEnabled();
  expect(preparing).toBeBusy();
  expect(screen.getByText("Tap to view progress")).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Already in player" })).toBeNull();
  await fireEvent.press(preparing);
  expect(mockController.toggle).not.toHaveBeenCalled();
  expect(mockController.play).not.toHaveBeenCalled();
  expect(mockOpenPlayer).toHaveBeenCalledTimes(1);
});

it("offers retry when the current narration fails", async () => {
  mockAudio = { ...mockAudio, current: track, phase: "error" };
  await renderActions();
  await fireEvent.press(screen.getByRole("button", { name: "Retry audio guide" }));
  expect(mockController.toggle).toHaveBeenCalledTimes(1);
  expect(mockOpenPlayer).toHaveBeenCalledTimes(1);
});

it("queues a newly recognized artwork while another guide continues playing", async () => {
  mockAudio = {
    ...mockAudio,
    current: {
      work: { ...track.work, artworkId: "artwork-2" as Id<"artworks"> },
    },
    phase: "ready",
    playing: true,
  };
  await renderActions();
  await fireEvent.press(screen.getByRole("button", { name: "Add to queue" }));
  expect(mockController.enqueue).toHaveBeenCalledWith({
    work: expect.objectContaining({ artworkId }),
  });
  expect(playLightHaptic).toHaveBeenCalledTimes(1);
  expect(mockController.play).not.toHaveBeenCalled();
  expect(mockOpenPlayer).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Listen now" }));
  expect(mockController.play).toHaveBeenCalledTimes(1);
  expect(mockOpenPlayer).toHaveBeenCalledTimes(1);
});

it("marks queued artworks as added and prevents duplicate additions", async () => {
  mockAudio = {
    ...mockAudio,
    current: {
      work: { ...track.work, artworkId: "artwork-2" as Id<"artworks"> },
    },
    queue: [track],
    phase: "ready",
  };
  await renderActions();
  expect(screen.getByRole("button", { name: "Added to queue" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Listen now" })).toBeEnabled();
});

it("prepares the first queued guide without starting playback", async () => {
  await renderActions();
  await fireEvent.press(screen.getByRole("button", { name: "Add to queue" }));
  expect(mockController.play).toHaveBeenCalledWith({ work: expect.objectContaining({ artworkId }) }, false, true);
  expect(mockOpenPlayer).not.toHaveBeenCalled();
});

it("does not offer to queue the current artwork again when its research changes", async () => {
  mockAudio = {
    ...mockAudio,
    current: { work: { ...track.work, opening: "An earlier opening." } },
    phase: "ready",
  };
  await renderActions();
  expect(screen.getByRole("button", { name: "Already in player" })).toBeDisabled();
  await fireEvent.press(screen.getByRole("button", { name: "Play audio guide" }));
  expect(mockController.play).toHaveBeenCalledTimes(1);
});

it("offers the guide for a work with no research yet, leaving that research to its first play", async () => {
  mockEnrichment = { narrationAvailable: true };
  await renderActions();
  await fireEvent.press(screen.getByRole("button", { name: "Play audio guide" }));
  expect(mockController.play).toHaveBeenCalledWith({ work: expect.objectContaining({ artworkId, facts: [] }) });
});

it("keeps showing a first play's progress once the research it is writing lands", async () => {
  mockEnrichment = { narrationAvailable: true, narrationFacts: facts, narrationResearchUpdatedAt: 5 };
  mockAudio = {
    ...mockAudio,
    current: { work: { ...track.work, facts: [] } },
    phase: "loading",
    preparationStage: "generating",
  };
  await renderActions();
  await fireEvent.press(screen.getByRole("button", { name: "Generating narration…" }));
  expect(mockController.play).not.toHaveBeenCalled();
});

describe("without a connection", () => {
  const listenRow = () => (
    <ListenActions artworkId={artworkId} title="Water Lilies" artist="Claude Monet" scanId="scan-1" />
  );
  const finished = {
    narrationAvailable: true,
    narrationFacts: facts,
    narrationResearchUpdatedAt: 5,
    narrationRenderId: "render-1",
  };
  /** Opens and leaves the page while the server answers `answer`, as in an earlier launch. */
  async function visitedOnline(answer: typeof mockEnrichment) {
    mockEnrichment = answer;
    const view = await render(listenRow());
    await view.unmount();
    mockEnrichment = undefined;
  }
  function goOffline() {
    mockNetwork = { isConnected: false, isInternetReachable: false };
  }

  it("plays the guide on the phone after a start offline, with its length and sources", async () => {
    mockStoredGuides.add("render-1");
    await visitedOnline(finished);
    goOffline();
    mockCachedDuration = 79.8;
    await render(listenRow());
    expect(screen.getByText("1:19 · AI-generated voice")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Play audio guide", disabled: false, busy: false }));
    expect(mockController.play).toHaveBeenCalledWith({
      work: expect.objectContaining({ artworkId, facts, opening, researchUpdatedAt: 5, renderId: "render-1" }),
    });
    expect(mockOpenPlayer).toHaveBeenCalledTimes(1);
  });

  it("queues the guide on the phone behind the one playing", async () => {
    mockStoredGuides.add("render-1");
    await visitedOnline(finished);
    goOffline();
    mockAudio = {
      ...mockAudio,
      current: { work: { ...track.work, artworkId: "artwork-2" as Id<"artworks"> } },
      phase: "ready",
      playing: true,
    };
    await render(listenRow());
    await fireEvent.press(screen.getByRole("button", { name: "Add to queue" }));
    expect(mockController.enqueue).toHaveBeenCalledWith({
      work: expect.objectContaining({ artworkId, renderId: "render-1" }),
    });
  });

  it("offers the guide on the phone when the server can't be reached over a network that looks fine", async () => {
    mockStoredGuides.add("render-1");
    await visitedOnline(finished);
    await render(listenRow());
    expect(screen.getByRole("button", { name: "Play audio guide" })).toBeDisabled();
    await act(async () => {
      mockConnectionRetries = 1;
      mockConnectionListeners.forEach((listener) => listener());
    });
    expect(screen.getByRole("button", { name: "Play audio guide" })).toBeEnabled();
  });

  it("holds the row disabled when the phone doesn't have the guide", async () => {
    await visitedOnline(finished);
    goOffline();
    await render(listenRow());
    expect(screen.getByRole("button", { name: "Play audio guide" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add to queue" })).toBeDisabled();
  });

  it.each([
    ["withdrew the guide", { narrationAvailable: false }],
    ["cleared the guide for a new one", { ...finished, narrationRenderId: undefined }],
    ["replaced the guide with one the phone doesn't have", { ...finished, narrationRenderId: "render-2" }],
    ["removed the artwork", null],
  ])("no longer offers a stored guide once the server %s", async (_change, answer) => {
    mockStoredGuides.add("render-1");
    await visitedOnline(finished);
    await visitedOnline(answer);
    goOffline();
    await render(listenRow());
    expect(screen.getByRole("button", { name: "Play audio guide" })).toBeDisabled();
  });

  it("waits for the server's answer while it can be reached, because the stored guide may be out of date", async () => {
    mockStoredGuides.add("render-1");
    await visitedOnline(finished);
    await render(listenRow());
    expect(screen.getByRole("button", { name: "Play audio guide" })).toBeDisabled();
  });

  it("keeps the playing guide's row steady through reconnecting and the server's answer", async () => {
    mockStoredGuides.add("render-1");
    await visitedOnline(finished);
    goOffline();
    const view = await render(listenRow());
    await fireEvent.press(screen.getByRole("button", { name: "Play audio guide" }));
    const [playing] = mockController.play.mock.lastCall as [ListeningTrack];
    mockAudio = { ...mockAudio, current: playing, phase: "ready", playing: true, position: 5, duration: 80 };
    mockNetwork = { isConnected: true, isInternetReachable: true };
    await act(() => view.rerender(listenRow()));
    expect(screen.getByRole("button", { name: "Now playing" })).toBeEnabled();
    mockEnrichment = finished;
    await view.rerender(listenRow());
    expect(screen.getByRole("button", { name: "Now playing" })).toBeEnabled();
    expect(mockController.play).toHaveBeenCalledTimes(1);
    expect(mockController.toggle).not.toHaveBeenCalled();
  });
});
