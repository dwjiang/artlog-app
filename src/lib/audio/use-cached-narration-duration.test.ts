import { renderHook } from "@testing-library/react-native";

import { useCachedNarrationDuration } from "./use-cached-narration-duration";

const mockCached: Record<string, string> = { "render-1": "file:///cache/narration/render-1.mp3" };
const mockPlay = jest.fn();
const mockSources: (string | null)[] = [];
let mockStaleStatus = false;
jest.mock("./narration-renderer", () => ({
  cachedNarrationUri: (renderId: string) => mockCached[renderId],
}));
jest.mock("expo-audio", () => ({
  useAudioPlayer: (source: string | null) => {
    mockSources.push(source);
    return { source, id: source ?? "empty", duration: 0, play: mockPlay };
  },
  useAudioPlayerStatus: (player: { source: string | null; id: string }) => ({
    id: mockStaleStatus ? "previous-player" : player.id,
    isLoaded: !!player.source,
    duration: player.source ? 79.8 : 0,
  }),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockSources.length = 0;
  mockStaleStatus = false;
});

it("reads a cached file’s duration without starting playback", async () => {
  const { result } = await renderHook(() => useCachedNarrationDuration("render-1"));
  expect(result.current).toBe(79.8);
  expect(mockSources).toContain("file:///cache/narration/render-1.mp3");
  expect(mockPlay).not.toHaveBeenCalled();
});

it("leaves the duration unknown when the guide is not cached", async () => {
  const { result } = await renderHook(() => useCachedNarrationDuration("missing"));
  expect(result.current).toBeUndefined();
  expect(mockSources.every((source) => source === null)).toBe(true);
});

it("does not show a previous player’s duration while the new cached file is loading", async () => {
  mockStaleStatus = true;
  const { result } = await renderHook(() => useCachedNarrationDuration("render-1"));
  expect(mockSources).toContain("file:///cache/narration/render-1.mp3");
  expect(result.current).toBeUndefined();
});

it("clears the previous duration when the artwork or its guide changes", async () => {
  const { result, rerender } = await renderHook(
    ({ renderId }: { renderId: string }) => useCachedNarrationDuration(renderId),
    { initialProps: { renderId: "render-1" } },
  );
  expect(result.current).toBe(79.8);
  await rerender({ renderId: "missing" });
  expect(result.current).toBeUndefined();
});
