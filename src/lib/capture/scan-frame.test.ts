import { startingFrame } from "@/shared/wall/starting-frame";

import { scanFrame } from "./scan-frame";

const capturedAt = 1_766_239_509_312;

it("gives a scanned artwork the frame its saved copy starts in on the wall", () => {
  expect(scanFrame(capturedAt, false)).toBe(startingFrame(capturedAt));
});

it("leaves a photo of a wall label unframed", () => {
  expect(scanFrame(capturedAt, true)).toBeUndefined();
});
