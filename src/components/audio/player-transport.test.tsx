import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo } from "react-native";

import { dynamicTypeSizeCaps } from "@/components/dynamic-type-test-utils";
import { CompactBarMaxTextScale, CompactBarMaxTypeSize } from "@/constants/theme";
import { guideTimeline } from "@/lib/audio/guide-timeline";
import { audioTime } from "@/lib/audio/narration";
import type { NarrationPreparationStage } from "@/lib/audio/narration-preparation";
import { playLightHaptic, playSelectionHaptic } from "@/lib/ui/haptics";

import type { GuideSentence } from "../../../convex/lib/validators";
import { PlayerTransport } from "./player-transport";

const mockSeek = jest.fn();
const mockToggle = jest.fn();
const mockSetRate = jest.fn();
jest.mock("@/lib/ui/haptics");
const mockAudio = {
  current: { work: { artworkId: "artwork-1" } },
  renderId: "render-1",
  position: 12,
  duration: 120,
  availableDuration: 0,
  phase: "ready",
  preparationStage: undefined as NarrationPreparationStage | undefined,
  sentences: undefined as GuideSentence[] | undefined,
  waiting: false,
  rate: 1,
};
jest.mock("@/lib/audio/use-listening", () => ({
  useListening: () => ({
    ...mockAudio,
    playing: true,
    controller: { seek: mockSeek, toggle: mockToggle, setRate: mockSetRate, snapshot: () => mockAudio },
  }),
}));
// Four equally long sentences, one per section, so each section takes a quarter of the guide.
const guide: GuideSentence[] = [
  { sentence: "Ann Lee painted this harbor.", factIds: [], section: "hook" },
  { sentence: "Find the boat near the edge.", factIds: ["f1"], section: "look" },
  { sentence: "She sold it to pay her rent.", factIds: ["f1"], section: "story" },
  { sentence: "Its sea still looks so cold.", factIds: ["f1"], section: "takeaway" },
];
jest.mock("@react-native-community/slider", () => {
  const { View } = jest.requireActual("react-native");
  return function MockSlider(props: object) {
    return <View accessible accessibilityRole="adjustable" {...props} />;
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  mockAudio.current = { work: { artworkId: "artwork-1" } };
  mockAudio.renderId = "render-1";
  mockAudio.position = 12;
  mockAudio.duration = 120;
  mockAudio.availableDuration = 0;
  mockAudio.phase = "ready";
  mockAudio.preparationStage = undefined;
  mockAudio.sentences = undefined;
  mockAudio.waiting = false;
  mockAudio.rate = 1;
});

it("keeps the controls in place with a busy play button and the stage where the section goes", async () => {
  const announce = jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => {});
  mockAudio.phase = "loading";
  mockAudio.preparationStage = "generating";
  const { rerender } = await render(<PlayerTransport view="player" onView={jest.fn()} />);
  const play = screen.getByRole("button", { name: "Generating narration…" });
  expect(play).toBeBusy();
  expect(play).toBeDisabled();
  await fireEvent.press(play);
  expect(mockToggle).not.toHaveBeenCalled();
  expect(screen.getByRole("adjustable", { name: "Narration position" })).toHaveProp("disabled", true);
  expect(screen.getByRole("button", { name: "Back 15 seconds" })).toBeDisabled();
  expect(screen.getByText("Generating narration…")).toBeOnTheScreen();
  expect(screen.getByText("—:—")).toBeOnTheScreen();
  expect(screen.queryByText(/keep exploring|elapsed/)).toBeNull();
  expect(screen.getByRole("button", { name: "Transcript and sources" })).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Up next" })).toBeOnTheScreen();
  expect(announce).toHaveBeenCalledWith("Generating narration…");
  mockAudio.preparationStage = "buffering";
  await rerender(<PlayerTransport view="player" onView={jest.fn()} />);
  expect(screen.getByRole("button", { name: "Starting audio…" })).toBeBusy();
  expect(announce).toHaveBeenLastCalledWith("Starting audio…");
  mockAudio.phase = "ready";
  mockAudio.preparationStage = undefined;
  await rerender(<PlayerTransport view="player" onView={jest.fn()} />);
  expect(screen.getByRole("button", { name: "Pause narration" })).toBeEnabled();
  expect(screen.getByRole("adjustable", { name: "Narration position" })).toHaveProp("disabled", false);
  announce.mockRestore();
});

it("previews the drag position and seeks once to the final released value", async () => {
  await render(<PlayerTransport view="player" onView={jest.fn()} />);
  const slider = screen.getByRole("adjustable", { name: "Narration position" });
  await fireEvent(slider, "slidingStart", 12);
  await fireEvent(slider, "valueChange", 45);
  expect(screen.getByText("0:45")).toBeOnTheScreen();
  expect(screen.getByText("−1:15")).toBeOnTheScreen();
  expect(mockSeek).not.toHaveBeenCalled();
  await fireEvent(slider, "slidingComplete", 48);
  expect(mockSeek).toHaveBeenCalledTimes(1);
  expect(mockSeek).toHaveBeenCalledWith(48);
});

it.each(["artwork", "render", "session"])("discards a scrub when the %s changes before release", async (change) => {
  const { rerender } = await render(<PlayerTransport view="player" onView={jest.fn()} />);
  const slider = screen.getByRole("adjustable", { name: "Narration position" });
  await fireEvent(slider, "slidingStart", 12);
  await fireEvent(slider, "valueChange", 45);
  const finishOldDrag = slider.props.onSlidingComplete;
  if (change === "render") {
    mockAudio.renderId = "render-2";
  } else {
    mockAudio.current = { work: { artworkId: "artwork-2" } };
    if (change === "session") {
      await rerender(<PlayerTransport view="player" onView={jest.fn()} />);
      mockAudio.current = { work: { artworkId: "artwork-1" } };
    }
  }
  mockAudio.position = 3;
  await rerender(<PlayerTransport view="player" onView={jest.fn()} />);
  expect(screen.getByText("0:03")).toBeOnTheScreen();
  expect(screen.queryByText("0:45")).toBeNull();
  await act(() => finishOldDrag(48));
  expect(mockSeek).not.toHaveBeenCalled();
  const currentSlider = screen.getByRole("adjustable", { name: "Narration position" });
  await fireEvent(currentSlider, "slidingStart", 3);
  await fireEvent(currentSlider, "slidingComplete", 6);
  expect(mockSeek).toHaveBeenCalledWith(6);
});

it("stops previewing a drag once playback fails and the slider is disabled under it", async () => {
  const { rerender } = await render(<PlayerTransport view="player" onView={jest.fn()} />);
  const slider = screen.getByRole("adjustable", { name: "Narration position" });
  await fireEvent(slider, "slidingStart", 12);
  await fireEvent(slider, "valueChange", 45);
  expect(screen.getByText("0:45")).toBeOnTheScreen();
  mockAudio.phase = "error";
  await rerender(<PlayerTransport view="player" onView={jest.fn()} />);
  expect(screen.getByRole("adjustable", { name: "Narration position" })).toHaveProp("disabled", true);
  expect(screen.getByText("0:12")).toBeOnTheScreen();
  expect(screen.queryByText("0:45")).toBeNull();
});

it("ticks each time a drag carries the position into another section, and only while dragging", async () => {
  mockAudio.sentences = guide;
  await render(<PlayerTransport view="player" onView={jest.fn()} />);
  const slider = screen.getByRole("adjustable", { name: "Narration position" });
  await fireEvent(slider, "slidingStart", 12);
  await fireEvent(slider, "valueChange", 20);
  expect(playSelectionHaptic).not.toHaveBeenCalled();
  await fireEvent(slider, "valueChange", 45);
  await fireEvent(slider, "valueChange", 50);
  expect(playSelectionHaptic).toHaveBeenCalledTimes(1);
  await fireEvent(slider, "valueChange", 100);
  expect(playSelectionHaptic).toHaveBeenCalledTimes(2);
  await fireEvent(slider, "slidingComplete", 100);
  await fireEvent(slider, "valueChange", 10);
  expect(playSelectionHaptic).toHaveBeenCalledTimes(2);
});

it("taps as play toggles and ticks as the speed steps", async () => {
  await render(<PlayerTransport view="player" onView={jest.fn()} />);
  await fireEvent.press(screen.getByRole("button", { name: "Pause narration" }));
  expect(mockToggle).toHaveBeenCalledTimes(1);
  expect(playLightHaptic).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole("button", { name: "Playback speed, 1 times" }));
  expect(mockSetRate).toHaveBeenCalledWith(1.25);
  expect(playSelectionHaptic).toHaveBeenCalledTimes(1);
});

it("seeks when accessibility changes the value without a touch gesture", async () => {
  await render(<PlayerTransport view="player" onView={jest.fn()} />);
  await fireEvent(screen.getByRole("adjustable", { name: "Narration position" }), "valueChange", 18);
  expect(mockSeek).toHaveBeenCalledWith(18);
});

it("supports VoiceOver adjustments for position", async () => {
  await render(<PlayerTransport view="player" onView={jest.fn()} />);
  await fireEvent(screen.getByRole("adjustable", { name: "Narration position" }), "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  });
  expect(mockSeek).toHaveBeenCalledWith(27);
});

it("labels the speed, transcript, and queue buttons with visible text", async () => {
  await render(<PlayerTransport view="player" onView={jest.fn()} />);
  expect(screen.getByRole("button", { name: "Playback speed, 1 times" })).toHaveTextContent("1×Speed");
  expect(screen.getByRole("button", { name: "Transcript and sources" })).toHaveTextContent("Transcript");
  expect(screen.getByRole("button", { name: "Up next" })).toHaveTextContent("Up next");
});

it("stops the whole panel's text growing at accessibility sizes, like a tab bar's, so a list keeps room above it", async () => {
  mockAudio.sentences = guide;
  mockAudio.waiting = true;
  await render(<PlayerTransport view="transcript" onView={jest.fn()} />);
  for (const text of ["Ready to play", "0:12", "−1:48", "1×", "Speed", "Transcript", "Up next"]) {
    expect(screen.getByText(text).props.maxFontSizeMultiplier).toBe(CompactBarMaxTextScale);
  }
  // The section name is native text, capped at the largest standard size through its SwiftUI environment.
  expect(dynamicTypeSizeCaps(screen.getByRole("checkbox", { name: "Opening" }))).toEqual([
    expect.objectContaining({ max: CompactBarMaxTypeSize }),
  ]);
});

it("keeps the preparing stage at the panel's text cap", async () => {
  mockAudio.phase = "loading";
  mockAudio.preparationStage = "generating";
  await render(<PlayerTransport view="queue" onView={jest.fn()} />);
  expect(screen.getByText("Generating narration…").props.maxFontSizeMultiplier).toBe(CompactBarMaxTextScale);
  expect(screen.getByText("—:—").props.maxFontSizeMultiplier).toBe(CompactBarMaxTextScale);
});

it("shows the live guide's actual speed until the selected speed can take effect", async () => {
  mockAudio.rate = 2;
  mockAudio.duration = 0;
  mockAudio.availableDuration = 12;
  const { rerender } = await render(<PlayerTransport view="player" onView={jest.fn()} />);
  const speed = screen.getByRole("button", { name: "Playback speed, 1 times" });
  expect(speed).toHaveTextContent("1×Speed");
  expect(speed).toBeDisabled();
  await fireEvent.press(speed);
  expect(mockSetRate).not.toHaveBeenCalled();
  mockAudio.duration = 120;
  await rerender(<PlayerTransport view="player" onView={jest.fn()} />);
  expect(screen.getByRole("button", { name: "Playback speed, 2 times" })).toBeEnabled();
});

it("names the section being spoken and jumps to the start of another", async () => {
  mockAudio.sentences = guide;
  const { rerender } = await render(<PlayerTransport view="player" onView={jest.fn()} />);
  expect(screen.getByRole("checkbox", { name: "Opening", checked: true })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("checkbox", { name: "The story" }));
  expect(mockSeek).toHaveBeenCalledWith(60, { clamp: false });
  mockAudio.position = 75;
  await rerender(<PlayerTransport view="player" onView={jest.fn()} />);
  expect(screen.getByRole("checkbox", { name: "The story", checked: true })).toBeOnTheScreen();
});

it("offers no section jumps until the guide can seek", async () => {
  mockAudio.sentences = guide;
  mockAudio.duration = 0;
  await render(<PlayerTransport view="player" onView={jest.fn()} />);
  expect(screen.getByRole("checkbox", { name: "Takeaway" })).toBeDisabled();
});

it("keeps ungenerated sections disabled until their starts are available", async () => {
  mockAudio.sentences = guide;
  mockAudio.duration = 0;
  mockAudio.availableDuration = 4;
  const { rerender } = await render(<PlayerTransport view="player" onView={jest.fn()} />);
  expect(screen.getByRole("checkbox", { name: "Look closer" })).toBeEnabled();
  const story = screen.getByRole("checkbox", { name: "The story" });
  expect(story).toBeDisabled();
  expect(screen.getByRole("checkbox", { name: "Takeaway" })).toBeDisabled();
  await fireEvent.press(story);
  expect(mockSeek).not.toHaveBeenCalled();
  const start = guideTimeline(guide).starts[2];
  mockAudio.availableDuration = start + 1;
  await rerender(<PlayerTransport view="player" onView={jest.fn()} />);
  expect(story).toBeEnabled();
  await fireEvent.press(story);
  expect(mockSeek).toHaveBeenCalledWith(start, { clamp: false });
  mockAudio.duration = 120;
  await rerender(<PlayerTransport view="player" onView={jest.fn()} />);
  expect(screen.getByRole("checkbox", { name: "Takeaway" })).toBeEnabled();
});

it("says a queued guide is ready only once it is, without hiding its sections", async () => {
  mockAudio.waiting = true;
  mockAudio.phase = "loading";
  const { rerender } = await render(<PlayerTransport view="player" onView={jest.fn()} />);
  expect(screen.queryByText("Ready to play")).toBeNull();
  mockAudio.phase = "ready";
  mockAudio.sentences = guide;
  await rerender(<PlayerTransport view="player" onView={jest.fn()} />);
  expect(screen.getByText("Ready to play")).toBeOnTheScreen();
  expect(screen.getByRole("checkbox", { name: "Opening", checked: true })).toBeOnTheScreen();
});

it("marks transcript selection and returns to the artwork when tapped again", async () => {
  const onView = jest.fn();
  await render(<PlayerTransport view="transcript" onView={onView} />);
  const transcript = screen.getByRole("button", {
    name: "Transcript and sources",
    selected: true,
  });
  await fireEvent.press(transcript);
  expect(onView).toHaveBeenCalledWith("player");
});

it("keeps Up next selected while adding saved artworks", async () => {
  const onView = jest.fn();
  await render(<PlayerTransport view="saved" onView={onView} />);
  await fireEvent.press(screen.getByRole("button", { name: "Up next", selected: true }));
  expect(onView).toHaveBeenCalledWith("player");
});

it("offers no seeking and no time left while the narration's length is still unknown", async () => {
  mockAudio.duration = 0;
  await render(<PlayerTransport view="player" onView={jest.fn()} />);
  const slider = screen.getByRole("adjustable", { name: "Narration position" });
  expect(slider).toHaveProp("disabled", true);
  expect(slider).toHaveProp("value", 0);
  expect(slider).toHaveAccessibilityValue({ text: "0:12" });
  expect(screen.getByRole("button", { name: "Back 15 seconds" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Forward 15 seconds" })).toBeDisabled();
  expect(screen.queryByText(/^−/)).not.toBeOnTheScreen();
  await fireEvent(slider, "accessibilityAction", { nativeEvent: { actionName: "increment" } });
  expect(mockSeek).not.toHaveBeenCalled();
});

it("spans a live guide's estimated length and counts the time left in it while its audio is still generating", async () => {
  mockAudio.sentences = guide;
  mockAudio.duration = 0;
  mockAudio.availableDuration = 4;
  await render(<PlayerTransport view="player" onView={jest.fn()} />);
  const slider = screen.getByRole("adjustable", { name: "Narration position" });
  expect(slider.props.maximumValue).toBeGreaterThan(4);
  expect(slider).toHaveAccessibilityValue({ text: "0:12 of 0:04 available" });
  expect(screen.getByText(`−${audioTime(guideTimeline(guide).length - 12)}`)).toBeOnTheScreen();
  expect(screen.queryByText(/available/)).not.toBeOnTheScreen();
});

it("enables the growing generated range and counts the time left until the full duration arrives", async () => {
  mockAudio.duration = 0;
  const { rerender } = await render(<PlayerTransport view="player" onView={jest.fn()} />);
  mockAudio.availableDuration = 24;
  await rerender(<PlayerTransport view="player" onView={jest.fn()} />);
  const slider = screen.getByRole("adjustable", { name: "Narration position" });
  expect(slider).toHaveProp("disabled", false);
  expect(slider).toHaveProp("maximumValue", 24);
  expect(slider).toHaveProp("value", 12);
  expect(slider).toHaveAccessibilityValue({ text: "0:12 of 0:24 available" });
  expect(screen.getByText("−0:12")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Back 15 seconds" })).toBeEnabled();
  await fireEvent(slider, "slidingStart", 12);
  await fireEvent(slider, "valueChange", 18);
  expect(screen.getByText("−0:06")).toBeOnTheScreen();
  mockAudio.availableDuration = 48;
  await rerender(<PlayerTransport view="player" onView={jest.fn()} />);
  expect(slider).toHaveProp("maximumValue", 24);
  expect(slider).toHaveProp("value", 18);
  await fireEvent(slider, "slidingComplete", 18);
  expect(mockSeek).toHaveBeenCalledWith(18);
  expect(slider).toHaveProp("maximumValue", 48);
  mockAudio.duration = 60;
  await rerender(<PlayerTransport view="player" onView={jest.fn()} />);
  expect(slider).toHaveProp("maximumValue", 60);
  expect(screen.getByText("−0:48")).toBeOnTheScreen();
});
