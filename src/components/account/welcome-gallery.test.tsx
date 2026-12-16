import { act, fireEvent, render, screen, within } from "@testing-library/react-native";

import { storyChipAnchor, WelcomeGallery } from "./welcome-gallery";
import { fitStage } from "./welcome-room";

// jest-expo gives every bundled recording the same ID.
jest.mock("../../../assets/audio/welcome-story.m4a", () => 101);
jest.mock("../../../assets/audio/story-starry-night.m4a", () => 102);
jest.mock("../../../assets/audio/story-mona-lisa.m4a", () => 103);
jest.mock("../../../assets/audio/story-sunflowers.m4a", () => 104);
jest.mock("../../../assets/audio/story-great-wave.m4a", () => 105);

jest.mock("react-native-worklets", () => jest.requireActual("react-native-worklets/lib/module/mock"));
jest.mock("react-native-reanimated", () => ({
  ...jest.requireMock("react-native-reanimated/mock"),
  cubicBezier: () => "ease-out",
}));
jest.mock("@/hooks/use-reduced-motion", () => ({ useReducedMotion: () => false }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 54, bottom: 34, left: 0, right: 0 }),
}));
jest.mock("@shopify/react-native-skia", () => ({
  Canvas: jest.requireActual("react-native").View,
  Path: jest.requireActual("react-native").View,
}));

type Status = { playing: boolean; currentTime: number; duration: number };
const mockStory = {
  status: { playing: false, currentTime: 0, duration: 18 } as Status,
  listeners: new Set<() => void>(),
  set(next: Partial<Status>) {
    this.status = { ...this.status, ...next };
    for (const listener of this.listeners) listener();
  },
};
const mockPlayer = {
  get playing() {
    return mockStory.status.playing;
  },
  play: jest.fn(() => mockStory.set({ playing: true })),
  pause: jest.fn(() => mockStory.set({ playing: false })),
  replace: jest.fn(() => mockStory.set({ playing: false, currentTime: 0 })),
  seekTo: jest.fn(async (currentTime: number) => mockStory.set({ currentTime })),
};
const mockConfigure = jest.fn(async () => {});
const mockUseAudioPlayer = jest.fn<typeof mockPlayer, [number]>(() => mockPlayer);
jest.mock("expo-audio", () => {
  const { useSyncExternalStore } = jest.requireActual<typeof import("react")>("react");
  return {
    setAudioModeAsync: () => mockConfigure(),
    useAudioPlayer: (source: number) => mockUseAudioPlayer(source),
    useAudioPlayerStatus: () =>
      useSyncExternalStore(
        (listener: () => void) => {
          mockStory.listeners.add(listener);
          return () => mockStory.listeners.delete(listener);
        },
        () => mockStory.status,
      ),
  };
});

const gallery = (active = true) => <WelcomeGallery active={active} />;

beforeEach(() => {
  mockStory.status = { playing: false, currentTime: 0, duration: 18 };
  jest.clearAllMocks();
});

it.each(["mona-lisa", "sunflowers"] as const)("keeps the widest %s control clear of neighboring paintings", (key) => {
  // On the SE at XXXL the upper two paintings end at y=394.5. The outer paintings leave x=116.5…280.5 free.
  const stage = fitStage({ width: 375, header: 0, sheet: 287 }, 352);
  const anchor = storyChipAnchor(key, stage, 618);
  const width = "maxWidth" in anchor ? anchor.maxWidth : 375;
  const left = anchor.left ?? 375 - anchor.right - width;
  expect(anchor.top).toBeGreaterThan(394.5);
  expect(left).toBeGreaterThan(116.5);
  expect(left + width).toBeLessThan(280.5);
});

it("stays silent, with no story chip, until a painting is tapped", async () => {
  await render(gallery());
  expect(
    screen.getByRole("header", { name: "Welcome to Artlog. Point at a painting. Learn its story." }),
  ).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: /^(Play|Pause) / })).toBeNull();
  expect(mockUseAudioPlayer).toHaveBeenCalledWith(101);
  expect(mockPlayer.play).not.toHaveBeenCalled();
});

it("plays the story of the painting tapped, and pauses and resumes it from its chip", async () => {
  await render(gallery());
  await fireEvent.press(screen.getByRole("button", { name: "Mona Lisa" }));
  expect(mockConfigure).toHaveBeenCalled();
  expect(mockPlayer.replace).toHaveBeenCalledWith(103);
  expect(mockPlayer.play).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Mona Lisa" })).toBeSelected();

  await act(() => mockStory.set({ currentTime: 4 }));
  const chip = screen.getByRole("button", { name: "Pause Mona Lisa" });
  await fireEvent.press(within(chip).getByText("Mona Lisa", { includeHiddenElements: true }));
  expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole("button", { name: "Play Mona Lisa" }));
  expect(mockPlayer.seekTo).not.toHaveBeenCalled();
  expect(mockPlayer.replace).toHaveBeenCalledTimes(1);
  expect(mockPlayer.play).toHaveBeenCalledTimes(2);
});

it("switches to another painting's story, and starts a finished one over", async () => {
  await render(gallery());
  // Washington's story is the one loaded first, so it plays without a swap.
  await fireEvent.press(screen.getByRole("button", { name: "Washington Crossing the Delaware" }));
  expect(mockPlayer.replace).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "The Great Wave off Kanagawa" }));
  expect(mockPlayer.replace).toHaveBeenLastCalledWith(105);
  expect(screen.getByRole("button", { name: "Pause The Great Wave off Kanagawa" })).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Washington Crossing the Delaware" })).not.toBeSelected();

  await act(() => mockStory.set({ playing: false, currentTime: 18 }));
  await fireEvent.press(screen.getByRole("button", { name: "The Great Wave off Kanagawa" }));
  expect(mockPlayer.seekTo).toHaveBeenCalledWith(0);
  expect(mockPlayer.play).toHaveBeenCalledTimes(3);
});

it("honors Play on the newly selected painting while its audio session is still configuring", async () => {
  await render(gallery());
  await fireEvent.press(screen.getByRole("button", { name: "Mona Lisa" }));
  let resolve!: () => void;
  mockConfigure.mockReturnValueOnce(
    new Promise<void>((done) => {
      resolve = done;
    }),
  );
  await fireEvent.press(screen.getByRole("button", { name: "Sunflowers" }));
  await fireEvent.press(screen.getByRole("button", { name: "Play Sunflowers" }));
  await act(async () => resolve());
  expect(mockPlayer.replace).toHaveBeenLastCalledWith(104);
  expect(screen.getByRole("button", { name: "Pause Sunflowers" })).toBeOnTheScreen();
});

it("plays even when the audio session can't be configured", async () => {
  mockConfigure.mockRejectedValueOnce(new Error("session busy"));
  await render(gallery());
  await fireEvent.press(screen.getByRole("button", { name: "Sunflowers" }));
  expect(mockPlayer.play).toHaveBeenCalled();
});

it("pauses the story when the visitor moves on to the next page", async () => {
  const view = await render(gallery());
  await fireEvent.press(screen.getByRole("button", { name: "The Starry Night" }));
  expect(mockPlayer.replace).toHaveBeenCalledWith(102);
  await view.rerender(gallery(false));
  expect(mockPlayer.pause).toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Play The Starry Night" })).toBeOnTheScreen();
});

it("stays silent after leaving while a replacement story loads", async () => {
  const view = await render(gallery());
  await fireEvent.press(screen.getByRole("button", { name: "Washington Crossing the Delaware" }));
  // iOS queues a native resume when replacing a playing item, even if paused before it loads.
  let resumeOnReady = false;
  mockPlayer.replace.mockImplementationOnce(() => {
    resumeOnReady = mockPlayer.playing;
    mockStory.set({ playing: false, currentTime: 0 });
  });
  await fireEvent.press(screen.getByRole("button", { name: "Sunflowers" }));
  await view.rerender(gallery(false));
  if (resumeOnReady) await act(() => mockPlayer.play());
  expect(mockPlayer.playing).toBe(false);
});
