import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { ToastLayer } from "@/components/toast";
import type { SavedWork } from "@/db/schema";
import { getLocalOwner, invalidateOwnerIdentity, switchOwner } from "@/lib/account/owner-store";
import { playLightHaptic } from "@/lib/ui/haptics";
import { dismissToast } from "@/lib/ui/toast";

import { AddSavedWorks } from "./add-saved-works";
import * as thumbnail from "./artwork-thumbnail";

const mockReportError = jest.fn();
jest.mock("@/lib/observability", () => ({ reportError: (...args: unknown[]) => mockReportError(...args) }));
jest.mock("expo-network", () => ({
  getNetworkStateAsync: async () => ({ isConnected: true, isInternetReachable: true }),
}));
const mockQuery = jest.fn();
jest.mock("convex/react", () => ({ useConvex: () => ({ query: mockQuery }) }));
let mockWorks: SavedWork[] = [];
jest.mock("@/db/use-live-query", () => ({
  useLiveQuery: () => ({ data: mockWorks, updatedAt: new Date() }),
}));
jest.mock("@/db/repos/saved-works", () => ({ listSavedWorks: () => undefined }));
const mockEnqueue = jest.fn();
let mockPlaying: object | undefined;
jest.mock("@/lib/audio/use-listening", () => ({
  useListeningTracks: () => ({
    queue: [],
    controller: { enqueue: mockEnqueue, snapshot: () => ({ current: mockPlaying }) },
  }),
}));
jest.mock("@/lib/ui/haptics");

const savedWork = (localId: string, title: string): SavedWork =>
  ({ owner: getLocalOwner(), localId, title, artist: "Claude Monet", artworkId: `artwork-${localId}` }) as SavedWork;
const narration = {
  narrationAvailable: true,
  narrationFacts: [],
  narrationOpening: "This is Water Lilies, by Claude Monet.",
  thumbnailUrl: "https://museum.example/lilies.jpg",
};
const deferred = <T,>() => {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};
// The list as the player shows it, under the player's own toasts.
const list = () => (
  <>
    <AddSavedWorks />
    <ToastLayer offset={0} />
  </>
);
const addButtons = () => screen.getAllByRole("button", { name: "Add" });

beforeEach(() => {
  jest.clearAllMocks();
  mockPlaying = { work: { artworkId: "artwork-kiss" } };
  mockWorks = [savedWork("lilies", "Water Lilies"), savedWork("bridge", "The Japanese Footbridge")];
});
afterEach(() => {
  dismissToast();
  jest.useRealTimers();
  switchOwner("device:test-installation", "test-scope");
});

it("queues a saved work once its narration is found", async () => {
  mockQuery.mockResolvedValue(narration);
  await render(list());
  await fireEvent.press(addButtons()[0]);
  expect(mockEnqueue).toHaveBeenCalledWith({
    work: expect.objectContaining({ artworkId: "artwork-lilies", title: "Water Lilies", savedId: "lilies" }),
  });
  expect(screen.getAllByRole("button", { name: "Add", disabled: false })).toHaveLength(2);
});

it("says when a saved work has no narration yet", async () => {
  mockQuery.mockResolvedValue({ narrationAvailable: false });
  await render(list());
  await fireEvent.press(addButtons()[1]);
  expect(screen.getByRole("alert")).toHaveTextContent("Narration isn’t available for The Japanese Footbridge yet.");
  expect(mockEnqueue).not.toHaveBeenCalled();
});

it("shows a failure outside the list, so a scrolled list cannot hide it, and retries from there", async () => {
  mockQuery.mockRejectedValueOnce(new Error("Server Error")).mockResolvedValue(narration);
  await render(list());
  await fireEvent.press(addButtons()[1]);
  const around: string[] = [];
  for (let node = screen.getByRole("alert").parent; node; node = node.parent) around.push(node.type);
  expect(around).not.toContain("RCTScrollView");
  await fireEvent.press(screen.getByRole("button", { name: "Retry" }));
  expect(mockEnqueue).toHaveBeenCalledWith({ work: expect.objectContaining({ savedId: "bridge" }) });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("reports a lookup the server failed, without blaming the connection", async () => {
  const failure = new Error("[CONVEX Q(artworks:enrichment)] [Request ID: abc] Server Error");
  mockQuery.mockRejectedValue(failure);
  await render(list());
  await fireEvent.press(addButtons()[0]);
  expect(screen.getByRole("alert")).toHaveTextContent("Narration is unavailable right now.");
  expect(mockReportError).toHaveBeenCalledWith(failure, "narration.queue.lookup", {
    data: { artworkId: "artwork-lilies" },
  });
  expect(screen.getAllByRole("button", { name: "Add", disabled: false })).toHaveLength(2);
});

it("stops waiting on a narration lookup that never answers, so every Add works again", async () => {
  jest.useFakeTimers();
  mockQuery.mockReturnValue(new Promise(() => {}));
  await render(list());
  await fireEvent.press(addButtons()[0]);
  expect(screen.getAllByRole("button", { name: "Add", disabled: true })).toHaveLength(2);
  await act(async () => {
    jest.advanceTimersByTime(15_000);
  });
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t load narration. Check your connection and try again.");
  expect(mockReportError).toHaveBeenCalledWith(
    expect.objectContaining({ message: "Narration lookup timed out" }),
    "narration.queue.lookup",
    { data: { artworkId: "artwork-lilies" } },
  );
  expect(screen.getAllByRole("button", { name: "Add", disabled: false })).toHaveLength(2);
  expect(mockEnqueue).not.toHaveBeenCalled();
});

it.each([
  ["the journal identity changed", invalidateOwnerIdentity],
  ["listening stopped", () => (mockPlaying = undefined)],
])("drops a lookup that finishes after %s, and lets Add work again", async (_change, change) => {
  const lookup = deferred<typeof narration>();
  mockQuery.mockReturnValue(lookup.promise);
  await render(list());
  await fireEvent.press(addButtons()[0]);
  await act(async () => {
    change();
    lookup.resolve(narration);
  });
  expect(mockEnqueue).not.toHaveBeenCalled();
  expect(playLightHaptic).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getAllByRole("button", { name: "Add", disabled: false })).toHaveLength(2);
});

it("stays quiet about a lookup that fails after listening stopped", async () => {
  let fail: (cause: Error) => void = () => {};
  mockQuery.mockReturnValue(new Promise((_, reject) => (fail = reject)));
  await render(list());
  await fireEvent.press(addButtons()[0]);
  await act(async () => {
    mockPlaying = undefined;
    fail(new Error("Server Error"));
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getAllByRole("button", { name: "Add", disabled: false })).toHaveLength(2);
});

it("draws no work again when the player around it re-renders", async () => {
  const thumbnails = jest.spyOn(thumbnail, "ArtworkThumbnail");
  await render(<AddSavedWorks />);
  expect(thumbnails).toHaveBeenCalledTimes(2);
  await screen.rerender(<AddSavedWorks />);
  expect(thumbnails).toHaveBeenCalledTimes(2);
});
