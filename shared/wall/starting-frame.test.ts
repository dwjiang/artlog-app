import { startingFrame, STARTING_FRAMES } from "./starting-frame";

const CAPTURED_AT = Date.UTC(2026, 11, 20, 14, 5, 9, 312);

it("keeps one artwork in the same frame every time it opens", () => {
  expect(startingFrame(CAPTURED_AT)).toBe(startingFrame(CAPTURED_AT));
});

it.each([
  ["camera scans", 61_234.7],
  // Library photos carry whole-second capture times.
  ["library photos", 37_000],
])("mixes every starting frame across a visit's %s", (_name, interval) => {
  const frames = Array.from({ length: 200 }, (_, index) => startingFrame(CAPTURED_AT + Math.round(index * interval)));
  for (const frame of STARTING_FRAMES) {
    expect(frames.filter((item) => item === frame).length).toBeGreaterThan(20);
  }
});
