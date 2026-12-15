import { playbackControl } from "./playback-control";

it("shows preparation progress in place of the control while a guide is being prepared", () => {
  expect(playbackControl({ phase: "loading", preparationStage: "downloading", playing: false })).toEqual({
    kind: "preparing",
    label: "Downloading audio…",
  });
  expect(playbackControl({ phase: "loading", playing: false })).toEqual({
    kind: "preparing",
    label: "Preparing narration…",
  });
});

it("offers retry after a failure, otherwise pause or play", () => {
  expect(playbackControl({ phase: "error", playing: false })).toEqual({
    kind: "retry",
    icon: "arrow.clockwise",
    label: "Retry narration",
  });
  expect(playbackControl({ phase: "ready", playing: true })).toEqual({
    kind: "pause",
    icon: "pause.fill",
    label: "Pause narration",
  });
  for (const phase of ["ready", "idle"] as const) {
    expect(playbackControl({ phase, playing: false })).toEqual({
      kind: "play",
      icon: "play.fill",
      label: "Play narration",
    });
  }
});
