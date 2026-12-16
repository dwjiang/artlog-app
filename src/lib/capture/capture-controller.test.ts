import { canDetect, canStart, CaptureController, STEADY_CAPTURE_MS } from "./capture-controller";
import type { DeviceMotion } from "./device-motion";
import { MISS_GRACE_MS, previewQuad, STABLE_WINDOW_MS, toCorners, type FrameSize } from "./rectangle";
import type { Quad } from "./stages";

const frame = { width: 768, height: 1024 };
const painting: Quad = [
  [0.15, 0.25],
  [0.85, 0.25],
  [0.85, 0.75],
  [0.15, 0.75],
];
const small: Quad = [
  [0.35, 0.35],
  [0.65, 0.35],
  [0.65, 0.65],
  [0.35, 0.65],
];
const shifted = (dx: number, dy = 0) => painting.map(([x, y]) => [x + dx, y + dy]) as Quad;
const aimed: DeviceMotion = { rotationRate: 0.05, upright: true };
function observe(
  controller: CaptureController,
  now: number,
  quads: Quad[] = [painting],
  preview: FrameSize = frame,
  motion?: DeviceMotion,
) {
  return controller.observe(
    {
      ...frame,
      observations: quads.map((quad) => ({
        confidence: 1,
        corners: toCorners(quad),
      })),
    },
    preview,
    now,
    motion,
  );
}
function hold(controller: CaptureController, from = 0, quads = [painting], preview = frame) {
  for (let now = from; now < from + STABLE_WINDOW_MS; now += 100) {
    expect(observe(controller, now, quads, preview)).toBeUndefined();
  }
  return observe(controller, from + STABLE_WINDOW_MS, quads, preview);
}
/** Holds the phone still on a view with `quads` until just before `until`, then observes at `until`. */
function keepStill(
  controller: CaptureController,
  from: number,
  until: number,
  quads: Quad[] = [],
  preview: FrameSize = frame,
  motion: DeviceMotion | undefined = aimed,
) {
  for (let now = from; now < until; now += 100) {
    expect(observe(controller, now, quads, preview, motion)).toBeUndefined();
  }
  return observe(controller, until, quads, preview, motion);
}
function failed(attempt = (controller: CaptureController) => hold(controller)!) {
  const controller = new CaptureController();
  const started = attempt(controller);
  controller.fail(started, "Adjust the angle to reduce glare");
  controller.finish(started);
  return controller;
}

it("captures once after a steady window of framing and blocks overlapping imports and detections", () => {
  const controller = new CaptureController();
  expect(hold(controller)).toMatchObject({ quad: painting, source: "camera", steady: false });
  expect(observe(controller, STABLE_WINDOW_MS + 100)).toBeUndefined();
  expect(controller.begin("library")).toBeUndefined();
  expect(controller.begin("camera")).toBeUndefined();
  expect(controller.getSnapshot().phase).toBe("capturing");
});

it("starts a shutter capture without live corners and blocks overlapping work", () => {
  const controller = new CaptureController();
  expect(controller.begin("camera")).toMatchObject({
    source: "camera",
    quad: null,
    valid: true,
  });
  expect(controller.begin("camera")).toBeUndefined();
  expect(observe(controller, 0)).toBeUndefined();
  expect(controller.getSnapshot().phase).toBe("capturing");
});

it("restarts stability after movement", () => {
  const controller = new CaptureController();
  for (let now = 0; now < STABLE_WINDOW_MS; now += 100) observe(controller, now);
  expect(observe(controller, STABLE_WINDOW_MS, [shifted(0.12, 0.12)])).toBeUndefined();
});

it("publishes preview-aligned corners and hold progress without rerendering the capture state", () => {
  const controller = new CaptureController();
  const preview = { width: 390, height: 700 };
  const stateChanged = jest.fn();
  const feedbackChanged = jest.fn();
  controller.subscribe(stateChanged);
  controller.subscribeFeedback(feedbackChanged);
  for (let now = 0; now <= 200; now += 100) {
    observe(controller, now, [painting], preview);
  }
  expect(controller.getFeedback()).toEqual({
    quad: previewQuad(painting, frame, preview),
    progress: 200 / STABLE_WINDOW_MS,
    guidance: "hold-still",
  });
  expect(feedbackChanged).toHaveBeenCalled();
  expect(stateChanged).not.toHaveBeenCalled();
  observe(controller, 300, []);
  expect(controller.getFeedback()?.progress).toBe(200 / STABLE_WINDOW_MS);
  observe(controller, 400);
  expect(controller.getFeedback()?.progress).toBe(400 / STABLE_WINDOW_MS);
  observe(controller, 500 + MISS_GRACE_MS, []);
  expect(controller.getFeedback()).toBeNull();
  observe(controller, 600 + MISS_GRACE_MS);
  expect(controller.getFeedback()?.progress).toBe(0);
  controller.resetDetection();
  expect(controller.getFeedback()).toBeNull();
});

it("rides through a dropped or misplaced detection shorter than the grace period", () => {
  const dropped = new CaptureController();
  for (let now = 0; now < STABLE_WINDOW_MS; now += 100) {
    expect(observe(dropped, now, now === 200 ? [] : [painting])).toBeUndefined();
  }
  expect(observe(dropped, STABLE_WINDOW_MS)).toMatchObject({ quad: painting });
  const misplaced = new CaptureController();
  for (let now = 0; now < STABLE_WINDOW_MS; now += 100) {
    expect(observe(misplaced, now, now === 200 ? [shifted(0.14)] : [painting])).toBeUndefined();
  }
  expect(observe(misplaced, STABLE_WINDOW_MS)).toMatchObject({ quad: painting });
});

it("shows a visible but small painting with the framing hint and no capture progress", () => {
  const controller = new CaptureController();
  expect(hold(controller, 0, [small])).toBeUndefined();
  expect(controller.getFeedback()).toEqual({
    quad: previewQuad(small, frame, frame),
    progress: 0,
    guidance: "move-closer",
  });
});

it("keeps the framing hint through a dropped detection shorter than the grace period", () => {
  const controller = new CaptureController();
  observe(controller, 0, [small]);
  for (let now = 100; now <= MISS_GRACE_MS; now += 100) {
    observe(controller, now, []);
    expect(controller.getFeedback()?.guidance).toBe("move-closer");
  }
  observe(controller, MISS_GRACE_MS + 100, []);
  expect(controller.getFeedback()).toBeNull();
});

it("asks to fit a painting that runs past the sides of the cover-fitted preview", () => {
  const controller = new CaptureController();
  const phone = { width: 390, height: 844 };
  expect(hold(controller, 0, [painting], phone)).toBeUndefined();
  expect(controller.getFeedback()).toEqual({
    quad: previewQuad(painting, frame, phone),
    progress: 0,
    guidance: "fit-whole-painting",
  });
});

it("hints at a painting that shows whole inside a boundary running off screen, not at that boundary", () => {
  const controller = new CaptureController();
  const phone = { width: 390, height: 844 };
  // `painting` runs past the sides of the phone preview, like a mat or screen around the small artwork.
  expect(hold(controller, 0, [painting, small], phone)).toBeUndefined();
  expect(controller.getFeedback()).toEqual({
    quad: previewQuad(small, frame, phone),
    progress: 0,
    guidance: "move-closer",
  });
});

it.each([true, false])("does not prefer a small clipped boundary (whole painting visible: %s)", (visible) => {
  const controller = new CaptureController();
  const phone = { width: 390, height: 844 };
  const clipped: Quad = [
    [0.17, 0.41],
    [0.7, 0.41],
    [0.7, 0.59],
    [0.17, 0.59],
  ];
  const quads = visible ? [painting, clipped, small] : [painting, clipped];
  expect(hold(controller, 0, quads, phone)).toBeUndefined();
  expect(controller.getFeedback()).toEqual({
    quad: previewQuad(visible ? small : painting, frame, phone),
    progress: 0,
    guidance: visible ? "move-closer" : "fit-whole-painting",
  });
});

it("clears feedback when pausing or starting either capture path", () => {
  const controller = new CaptureController();
  observe(controller, 0);
  controller.setActive(false);
  expect(controller.getFeedback()).toBeNull();
  controller.setActive(true);
  observe(controller, 100);
  const attempt = controller.begin("camera")!;
  expect(controller.getFeedback()).toBeNull();
  controller.fail(attempt, "Try again");
  controller.finish(attempt);
  observe(controller, 200);
  expect(controller.getFeedback()).toBeNull();
  controller.reset();
  expect(hold(controller, 300)).toBeDefined();
  expect(controller.getFeedback()).toBeNull();
});

it.each([
  [
    [
      [0.02, 0.2],
      [0.72, 0.2],
      [0.72, 0.8],
      [0.02, 0.8],
    ],
    { width: 390, height: 844 },
  ],
  [
    [
      [0.05, 0.05],
      [0.95, 0.05],
      [0.95, 0.4],
      [0.05, 0.4],
    ],
    frame,
  ],
  [
    [
      [0.35, 0.35],
      [0.65, 0.35],
      [0.65, 0.65],
      [0.35, 0.65],
    ],
    frame,
  ],
  [
    [
      [0.1, 0.1],
      [0.9, 0.1],
      [0.9, 0.9],
      [0.1, 0.4],
    ],
    frame,
  ],
] as [Quad, FrameSize][])("rejects cropped, off-center, small, or skewed candidates", (quad, preview) => {
  expect(hold(new CaptureController(), 0, [quad], preview)).toBeUndefined();
});

it("selects the largest eligible candidate from several rectangles", () => {
  const detail: Quad = [
    [0.2, 0.3],
    [0.8, 0.3],
    [0.8, 0.7],
    [0.2, 0.7],
  ];
  expect(hold(new CaptureController(), 0, [detail, painting])?.quad).toEqual(painting);
});

it("requires a new full window after the candidate leaves the visible preview for longer than the grace period", () => {
  const controller = new CaptureController();
  for (let now = 0; now < STABLE_WINDOW_MS; now += 100) observe(controller, now);
  observe(controller, STABLE_WINDOW_MS, [], frame);
  observe(controller, STABLE_WINDOW_MS + MISS_GRACE_MS + 100, [], frame);
  expect(hold(controller, STABLE_WINDOW_MS + MISS_GRACE_MS + 200)).toBeDefined();
});

it("does not recapture an unchanged failure, even with another candidate present or the phone held still", () => {
  const controller = failed();
  for (let now = 900; now <= 5000; now += 100) {
    expect(observe(controller, now, [painting, shifted(0.14, 0.14)], frame, aimed)).toBeUndefined();
  }
  expect(controller.getSnapshot()).toMatchObject({
    phase: "retry",
    rearm: "reframe",
  });
});

it("rearms after movement of 10% of the frame diagonal followed by fresh stability", () => {
  const controller = failed();
  expect(observe(controller, 900, [shifted(0.05)])).toBeUndefined();
  expect(controller.getSnapshot().phase).toBe("retry");
  expect(hold(controller, 1000, [shifted(0.13, 0.13)])).toBeDefined();
});

it("requires 700 ms of continuous absence before a fresh stable detection", () => {
  const controller = failed();
  observe(controller, 900, []);
  observe(controller, 1500, []);
  observe(controller, 1550);
  expect(controller.getSnapshot().phase).toBe("retry");
  observe(controller, 1600, []);
  observe(controller, 2300, []);
  expect(controller.getSnapshot()).toMatchObject({
    phase: "searching",
    message: undefined,
    rearm: undefined,
  });
  expect(hold(controller, 2400)).toBeDefined();
});

it("keeps a shutter failure on screen until the artwork leaves the frame or the shutter is pressed again", () => {
  const controller = failed((c) => c.begin("camera")!);
  expect(controller.getSnapshot()).toMatchObject({
    phase: "retry",
    message: "Adjust the angle to reduce glare",
    occupied: false,
    rearm: "shutter",
  });
  for (let now = 100; now <= 3000; now += 100) {
    expect(observe(controller, now, [shifted(0.1, 0.1)])).toBeUndefined();
  }
  expect(controller.getSnapshot().phase).toBe("retry");
  observe(controller, 3100, []);
  observe(controller, 3800, []);
  expect(hold(controller, 3900)).toBeDefined();
  const again = failed((c) => c.begin("camera")!);
  expect(again.begin("camera")).toBeDefined();
  expect(again.getSnapshot()).toMatchObject({
    phase: "capturing",
    message: undefined,
    rearm: undefined,
  });
});

it("pauses on focus loss or backgrounding and starts a fresh stability window", () => {
  const controller = new CaptureController();
  for (let now = 0; now < STABLE_WINDOW_MS; now += 100) observe(controller, now);
  controller.setActive(false);
  expect(observe(controller, STABLE_WINDOW_MS)).toBeUndefined();
  expect(controller.begin("camera")).toBeUndefined();
  controller.setActive(true);
  expect(hold(controller, 900)).toBeDefined();
});

it("cancels old ownership but retains the capture lock until pending work finishes", () => {
  const controller = new CaptureController();
  const attempt = hold(controller)!;
  controller.reset();
  expect(attempt.valid).toBe(false);
  expect(controller.begin("library")).toBeUndefined();
  expect(controller.result(attempt)).toBe(false);
  controller.finish(attempt);
  expect(hold(controller, 900)).toBeDefined();
});

it("blocks scanning on results and starts a fresh session on return", () => {
  const controller = new CaptureController();
  const attempt = hold(controller)!;
  controller.processing(attempt);
  controller.revealing(attempt);
  controller.finish(attempt);
  expect(controller.begin("library")).toBeUndefined();
  expect(controller.result(attempt)).toBe(true);
  expect(controller.result(attempt)).toBe(false);
  expect(hold(controller, 900)).toBeUndefined();
  expect(controller.begin("camera")).toBeUndefined();
  controller.reset();
  expect(hold(controller, 1800)).toBeDefined();
});

it("moves an attempt through processing, revealing and result only in order", () => {
  const controller = new CaptureController();
  const attempt = controller.begin("camera")!;
  controller.revealing(attempt);
  expect(controller.result(attempt)).toBe(false);
  expect(controller.getSnapshot().phase).toBe("capturing");
  controller.processing(attempt);
  controller.processing(attempt);
  expect(controller.getSnapshot().phase).toBe("processing");
  controller.revealing(attempt);
  expect(controller.getSnapshot().phase).toBe("revealing");
  expect(controller.result(attempt)).toBe(true);
  controller.processing(attempt);
  controller.revealing(attempt);
  expect(controller.getSnapshot().phase).toBe("result");
});

it("keeps a failure on screen when the failed attempt's reveal finishes loading late", () => {
  const controller = new CaptureController();
  const attempt = controller.begin("camera")!;
  controller.processing(attempt);
  controller.fail(attempt, "Adjust the angle to reduce glare");
  controller.revealing(attempt);
  expect(controller.result(attempt)).toBe(false);
  expect(controller.getSnapshot()).toMatchObject({
    phase: "retry",
    message: "Adjust the angle to reduce glare",
    rearm: "shutter",
  });
  controller.finish(attempt);
  expect(controller.begin("camera")).toBeDefined();
});

it("lets the shutter, an import or live detection start only once no attempt is unwinding or on screen", () => {
  const controller = new CaptureController();
  expect([canStart(controller.getSnapshot()), canDetect(controller.getSnapshot())]).toEqual([true, true]);
  const attempt = controller.begin("library")!;
  controller.reset();
  expect(controller.getSnapshot().phase).toBe("searching");
  expect([canStart(controller.getSnapshot()), canDetect(controller.getSnapshot())]).toEqual([false, false]);
  controller.finish(attempt);
  const failedImport = controller.begin("library")!;
  controller.fail(failedImport, "Fit all corners");
  controller.finish(failedImport);
  expect([canStart(controller.getSnapshot()), canDetect(controller.getSnapshot())]).toEqual([true, false]);
  const failedShot = controller.begin("camera")!;
  controller.fail(failedShot, "Adjust the angle to reduce glare");
  controller.finish(failedShot);
  expect([canStart(controller.getSnapshot()), canDetect(controller.getSnapshot())]).toEqual([true, true]);
});

it("holds a failed import until the user chooses another photo or uses the camera", () => {
  const controller = new CaptureController();
  const attempt = controller.begin("library")!;
  controller.fail(attempt, "Fit all corners");
  controller.finish(attempt);
  expect(controller.getSnapshot()).toMatchObject({
    phase: "retry",
    source: "library",
    rearm: undefined,
  });
  expect(hold(controller)).toBeUndefined();
  expect(controller.begin("library")).toBeDefined();
});

it("does not count an unexplained gap in camera frames as steady detection", () => {
  const controller = new CaptureController();
  observe(controller, 0);
  expect(observe(controller, MISS_GRACE_MS + 100)).toBeUndefined();
  expect(hold(controller, MISS_GRACE_MS + 100)).toBeDefined();
});

describe("holding the phone still", () => {
  it.each(["canceled import", "result", "focus loss"])("rearms for a new scan after %s", (reason) => {
    const controller = new CaptureController();
    const attempt = controller.begin(reason === "canceled import" ? "library" : "camera")!;
    if (reason === "result") {
      controller.processing(attempt);
      controller.result(attempt);
    }
    controller.finish(attempt);
    if (reason === "focus loss") controller.setActive(false);
    controller.reset();
    controller.setActive(true);
    expect(keepStill(controller, 0, STEADY_CAPTURE_MS)).toMatchObject({ steady: true });
  });

  it("captures the whole view when no outline is found", () => {
    const controller = new CaptureController();
    expect(keepStill(controller, 0, STEADY_CAPTURE_MS)).toMatchObject({ source: "camera", quad: null, steady: true });
    expect(controller.getSnapshot().phase).toBe("capturing");
  });

  it("captures the whole view when the outline never becomes capture-ready, such as one running off screen", () => {
    const phone = { width: 390, height: 844 };
    expect(keepStill(new CaptureController(), 0, STEADY_CAPTURE_MS, [painting], phone)).toMatchObject({
      quad: null,
      steady: true,
    });
  });

  it("captures a capture-ready outline with its corners first", () => {
    expect(keepStill(new CaptureController(), 0, STABLE_WINDOW_MS, [painting])).toMatchObject({
      quad: painting,
      steady: false,
    });
  });

  it.each([
    ["moving", { rotationRate: 0.5, upright: true }],
    ["lying flat", { rotationRate: 0.01, upright: false }],
    ["without motion sensors", undefined],
  ])("does not capture while the phone is %s", (_case, motion) => {
    const controller = new CaptureController();
    for (let now = 0; now <= 3 * STEADY_CAPTURE_MS; now += 100) {
      expect(observe(controller, now, [], frame, motion)).toBeUndefined();
    }
  });

  it("starts the wait over when the phone moves or detection pauses", () => {
    const controller = new CaptureController();
    keepStill(controller, 0, 1000);
    expect(observe(controller, 1100, [], frame, { rotationRate: 0.5, upright: true })).toBeUndefined();
    expect(keepStill(controller, 1200, 1200 + STEADY_CAPTURE_MS)).toMatchObject({ steady: true });
    const paused = new CaptureController();
    keepStill(paused, 0, 1000);
    expect(keepStill(paused, 1100 + MISS_GRACE_MS, 1100 + MISS_GRACE_MS + STEADY_CAPTURE_MS)).toMatchObject({
      steady: true,
    });
  });

  it("fails silently and waits for the phone to move before capturing the same view again", () => {
    const controller = new CaptureController();
    const attempt = keepStill(controller, 0, STEADY_CAPTURE_MS)!;
    controller.fail(attempt, "Hold steady and try again");
    controller.finish(attempt);
    expect(controller.getSnapshot()).toMatchObject({
      phase: "searching",
      occupied: false,
      message: undefined,
      rearm: undefined,
    });
    for (let now = STEADY_CAPTURE_MS + 100; now <= 5000; now += 100) {
      expect(observe(controller, now, [], frame, aimed)).toBeUndefined();
    }
    observe(controller, 5100, [], frame, { rotationRate: 0.5, upright: true });
    expect(keepStill(controller, 5200, 5200 + STEADY_CAPTURE_MS)).toMatchObject({ steady: true });
  });

  it("keeps capturing framed outlines while it waits for the phone to move", () => {
    const controller = new CaptureController();
    const attempt = keepStill(controller, 0, STEADY_CAPTURE_MS)!;
    controller.fail(attempt, "Hold steady and try again");
    controller.finish(attempt);
    expect(hold(controller, STEADY_CAPTURE_MS + 100)).toMatchObject({ quad: painting, steady: false });
  });
});
