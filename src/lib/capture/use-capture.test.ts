import { act, renderHook } from "@testing-library/react-native";
import { ConvexError } from "convex/values";
import { AccessibilityInfo } from "react-native";

import { confidentScan, missScan, softScan } from "@/components/scan/result/__fixtures__/scan";
import { anonymousOwner, switchOwner } from "@/lib/account/owner-store";
import { tagFailure } from "@/lib/failure-step";
import { reportError } from "@/lib/observability";
import { handOffAnswer } from "@/lib/result/use-scan";
import { playErrorHaptic, playLightHaptic, playSuccessHaptic } from "@/lib/ui/haptics";

import { painting } from "./__fixtures__/painting";
import type {
  CaptureDependencies,
  CaptureInput,
  CaptureOptions,
  CapturePayload,
  CaptureResult,
  IdentifyResponse,
} from "./stages";
import { useCapture } from "./use-capture";
import type { UprightPhoto } from "./use-upright-photo";

const mockVisit = jest.fn();
jest.mock("@/lib/convex-connection", () => ({ connectionDiagnostics: () => ({}) }));
jest.mock("@/lib/observability", () => ({
  reportError: jest.fn(),
  addBreadcrumb: jest.fn(),
}));
jest.mock("@/db/repos/visits", () => ({
  getVisit: (...args: unknown[]) => mockVisit(...args),
}));
jest.mock("@/lib/result/use-scan", () => ({ handOffAnswer: jest.fn() }));
const mockIdentify = jest.fn();
const mockPush = jest.fn();
const mockPipeline = jest.fn();
const mockPermission = jest.fn();
const mockPicker = jest.fn();
const mockVenueIdAt = jest.fn();
const mockResolveVenue = jest.fn();
const mockImageLoad = jest.fn();
const mockShrinkLibraryPhoto = jest.fn();
const mockRelease = jest.fn();
const mockRemoveCameraTempFile = jest.fn();
let mockReachable: boolean | undefined = true;

jest.mock("@/lib/venue/visit-sync", () => ({ resolveScanVisit: jest.fn() }));
jest.mock("convex/react", () => ({ useAction: () => mockIdentify }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/lib/files/local-image", () => ({
  loadLocalImage: (...args: unknown[]) => mockImageLoad(...args),
}));
jest.mock("@/lib/venue/use-venue", () => ({
  resolveVenueForScan: (...args: unknown[]) => mockResolveVenue(...args),
}));
jest.mock("expo-network", () => ({
  useNetworkState: () => ({ isInternetReachable: mockReachable }),
}));
jest.mock("@/lib/ui/haptics");
jest.mock("expo-image-picker", () => ({
  requestMediaLibraryPermissionsAsync: () => mockPermission(),
  launchImageLibraryAsync: (...args: unknown[]) => mockPicker(...args),
}));
jest.mock("@/lib/files/kept-photos", () => ({
  shrinkLibraryPhoto: (...args: unknown[]) => mockShrinkLibraryPhoto(...args),
}));
jest.mock("@/lib/files/camera-temp", () => ({
  removeCameraTempFile: (...args: unknown[]) => mockRemoveCameraTempFile(...args),
}));
jest.mock("./pipeline", () => ({
  runCapture: (...args: unknown[]) => mockPipeline(...args),
}));
jest.mock("@/lib/venue/venue-db", () => ({
  venueIdAt: (...args: unknown[]) => mockVenueIdAt(...args),
}));
jest.mock("./default-stages", () => ({
  captureOptions: { inputSize: 512, modelVersion: "test" },
  defaultStages: {},
}));

const photoUri = "file:///photo.jpg";
const takePhoto = async () => ({ filePath: "/photo.jpg", turns: 0 });
/** What the pipeline was given, with the venue lookup it runs alongside settled into it. */
async function pipelineInput(call = 0) {
  const { context, ...given } = mockPipeline.mock.calls[call][0] as CaptureInput;
  return { ...given, ...(await context) };
}

beforeEach(() => {
  jest.resetAllMocks();
  mockReachable = true;
  mockShrinkLibraryPhoto.mockImplementation(async (uri: string) => uri);
  mockImageLoad.mockResolvedValue({
    width: 512,
    height: 512,
    release: mockRelease,
  });
  mockPipeline.mockImplementation(async (_input: CaptureInput, deps: CaptureDependencies) => {
    await deps.onPrepared?.(painting);
    return { kind: "sent", scanId: "scan-id", timings: { total: 12 } };
  });
});

it.each([
  [{ kind: "sent", scanId: "scan-id" }, "scan-id"],
  [{ kind: "queued", localId: "capture-uuid" }, "local-capture-uuid"],
])("opens the matching result after capture: %s", async (result, scanId) => {
  mockPipeline.mockImplementation(async (_input: CaptureInput, deps: CaptureDependencies) => {
    await deps.onPrepared?.(painting);
    return { ...result, timings: { total: 12 } };
  });
  const hook = await renderHook(useCapture);
  await act(() => hook.result.current.captureManually(takePhoto));
  expect(mockPush).not.toHaveBeenCalled();
  await act(() => hook.result.current.completeReveal(hook.result.current.presentation!.attempt));
  expect(mockPush).toHaveBeenCalledWith({
    pathname: "/result/[scanId]",
    params: { scanId },
  });
  expect(hook.result.current.timings).toEqual({ total: 12 });
  const deps = mockPipeline.mock.calls[0][1] as CaptureDependencies;
  const payload = {
    owner: "device:test-installation",
    scope: "test-scope",
    cropUri: "file:///private.jpg",
    contentBounds: painting.contentBounds,
    photoUri: "file:///private-full.jpg",
    localId: "capture-uuid",
    visitLocalId: "local-visit",
  } as CapturePayload;
  await deps.identify(payload);
  expect(mockIdentify).toHaveBeenCalledWith({
    localId: "capture-uuid",
    scope: "test-scope",
    contentBounds: painting.contentBounds,
  });
});

it.each([
  [confidentScan, 1],
  [softScan, 0],
  [missScan, 0],
])("confirms only a named match with a success haptic as its result opens", async (response, successes) => {
  mockPipeline.mockImplementation(async (_input: CaptureInput, deps: CaptureDependencies) => {
    await deps.onPrepared?.(painting);
    return { kind: "sent", scanId: "scan-id", response, timings: { total: 12 } };
  });
  const hook = await renderHook(useCapture);
  await act(() => hook.result.current.captureManually(takePhoto));
  expect(playSuccessHaptic).not.toHaveBeenCalled();
  await act(() => hook.result.current.completeReveal(hook.result.current.presentation!.attempt));
  expect(mockPush).toHaveBeenCalledTimes(1);
  expect(playSuccessHaptic).toHaveBeenCalledTimes(successes);
  expect(handOffAnswer).toHaveBeenCalledWith(response);
  expect(jest.mocked(handOffAnswer).mock.invocationCallOrder[0]).toBeLessThan(mockPush.mock.invocationCallOrder[0]);
});

it("shows retake guidance without navigating", async () => {
  mockPipeline.mockResolvedValue({
    kind: "retake",
    message: "Hold steady",
    timings: { total: 2 },
  });
  const hook = await renderHook(useCapture);
  await act(() => hook.result.current.captureManually(takePhoto));
  expect(hook.result.current.state.message).toBe("Hold steady");
  expect(hook.result.current.state.phase).toBe("retry");
  expect(playErrorHaptic).toHaveBeenCalledTimes(1);
  expect(mockPush).not.toHaveBeenCalled();
  await act(() => hook.result.current.useCamera());
  expect(hook.result.current.state.message).toBeUndefined();
});

it("imports a kept-size copy without requesting library permission, and preserves EXIF capture time", async () => {
  mockShrinkLibraryPhoto.mockResolvedValue("file:///library-kept.jpg");
  mockPicker.mockResolvedValue({
    canceled: false,
    assets: [
      {
        uri: "file:///library.jpg",
        exif: { DateTimeOriginal: "2020:01:02 03:04:05" },
      },
    ],
  });
  const hook = await renderHook(useCapture);
  await act(() => hook.result.current.importPhoto());
  expect(mockPermission).not.toHaveBeenCalled();
  expect(mockPicker).toHaveBeenCalledWith({
    mediaTypes: ["images"],
    exif: true,
    quality: 1,
  });
  expect(mockShrinkLibraryPhoto).toHaveBeenCalledWith("file:///library.jpg");
  expect(await pipelineInput()).toEqual({
    photoUri: "file:///library-kept.jpg",
    quad: null,
    source: "library",
    capturedAt: new Date(2020, 0, 2, 3, 4, 5).getTime(),
  });
  expect(mockVenueIdAt).not.toHaveBeenCalled();
});

it("imports from a given photo source instead of the photo library, and stays idle when it picks nothing", async () => {
  const hook = await renderHook(useCapture);
  await act(() => hook.result.current.importPhoto(async () => null));
  expect(mockPipeline).not.toHaveBeenCalled();
  expect(hook.result.current.state.phase).toBe("searching");

  await act(() => hook.result.current.importPhoto(async () => ({ uri: "file:///cache/gallery-copy.jpg" })));
  expect(mockPicker).not.toHaveBeenCalled();
  expect(mockShrinkLibraryPhoto).toHaveBeenCalledWith("file:///cache/gallery-copy.jpg");
  expect(mockPipeline.mock.calls[0][0]).toMatchObject({
    photoUri: "file:///cache/gallery-copy.jpg",
    source: "library",
  });
});

it("imports without EXIF metadata without asking for the current venue", async () => {
  mockPicker.mockResolvedValue({
    canceled: false,
    assets: [{ uri: "file:///library.jpg", assetId: null, exif: undefined }],
  });
  const hook = await renderHook(useCapture);
  await act(() => hook.result.current.importPhoto());
  expect(mockPipeline).toHaveBeenCalledTimes(1);
  expect(mockResolveVenue).not.toHaveBeenCalled();
});

it("names the venue of an imported photo from its EXIF position without starting a visit", async () => {
  mockPicker.mockResolvedValue({
    canceled: false,
    assets: [
      {
        uri: "file:///library.jpg",
        exif: {
          GPSLatitude: 40.7794,
          GPSLatitudeRef: "N",
          GPSLongitude: 73.9633,
          GPSLongitudeRef: "W",
        },
      },
    ],
  });
  mockVenueIdAt.mockResolvedValue("museum-met");
  const hook = await renderHook(useCapture);
  await act(() => hook.result.current.importPhoto());
  expect(mockVenueIdAt).toHaveBeenCalledWith({ lat: 40.7794, lng: -73.9633 });
  expect(await pipelineInput()).toMatchObject({
    source: "library",
    venueId: "museum-met",
  });
  expect(await pipelineInput()).not.toHaveProperty("visitId");
});

it("imports without a venue when the local table cannot be read", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  mockPicker.mockResolvedValue({
    canceled: false,
    assets: [{ uri: "file:///library.jpg", exif: { GPSLatitude: 1, GPSLongitude: 2 } }],
  });
  mockVenueIdAt.mockRejectedValue(new Error("no table"));
  const hook = await renderHook(useCapture);
  await act(() => hook.result.current.importPhoto());
  expect(await pipelineInput()).toMatchObject({
    source: "library",
    venueId: undefined,
  });
  expect(hook.result.current.state.message).toBeUndefined();
});

it.each([
  { canceled: true, assets: null },
  { canceled: false, assets: [] },
])("leaves the screen unchanged when no photo is selected: %s", async (result) => {
  mockPicker.mockResolvedValue(result);
  const hook = await renderHook(useCapture);
  await act(() => hook.result.current.importPhoto());
  expect(mockPipeline).not.toHaveBeenCalled();
  expect(mockPush).not.toHaveBeenCalled();
  expect(reportError).not.toHaveBeenCalled();
  expect(hook.result.current.state.occupied).toBe(false);
  expect(hook.result.current.state.message).toBeUndefined();
});

it("releases the capture for another import after the picker fails", async () => {
  mockPicker.mockRejectedValueOnce(new Error("Picker unavailable"));
  const hook = await renderHook(useCapture);
  await act(() => hook.result.current.importPhoto());
  mockPicker.mockResolvedValueOnce({
    canceled: false,
    assets: [{ uri: "file:///library.jpg" }],
  });
  await act(() => hook.result.current.importPhoto());
  expect(mockPipeline).toHaveBeenCalledTimes(1);
  expect(hook.result.current.state.message).toBeUndefined();
});

it.each(["library_pick", "library_prepare"] as const)(
  "reports the library import step %s without attaching the selected asset",
  async (step) => {
    const error = Object.assign(new Error("Image unavailable"), { code: "ERR_FAILED_TO_READ_IMAGE" });
    const uri = "file:///private-photo.jpg";
    if (step === "library_pick") {
      mockPicker.mockRejectedValueOnce(error);
    } else {
      mockPicker.mockResolvedValueOnce({ canceled: false, assets: [{ uri }] });
      mockShrinkLibraryPhoto.mockRejectedValueOnce(error);
    }
    const hook = await renderHook(useCapture);
    await act(() => hook.result.current.importPhoto());
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(jest.mocked(reportError).mock.calls[0]?.[0]).toBe(error);
    expect(reportError).toHaveBeenCalledWith(error, "capture.process", {
      data: { step, source: "library", steady: false, online: true },
    });
    expect(JSON.stringify(jest.mocked(reportError).mock.calls)).not.toContain(uri);
    expect(mockPipeline).not.toHaveBeenCalled();
    expect(hook.result.current.state).toMatchObject({
      phase: "retry",
      occupied: false,
      message: "Couldn’t use that photo.",
    });
  },
);

it("reports a handled capture failure without including the photo", async () => {
  const error = new Error("Native image processing failed");
  tagFailure(error, { step: "embed" });
  mockPipeline.mockRejectedValue(error);
  const hook = await renderHook(useCapture);
  await act(() => hook.result.current.captureManually(takePhoto));
  expect(reportError).toHaveBeenCalledTimes(1);
  expect(reportError).toHaveBeenCalledWith(error, "capture.process", {
    data: { step: "embed", source: "camera", steady: false, online: true },
  });
  expect(JSON.stringify(jest.mocked(reportError).mock.calls)).not.toContain(photoUri);
  expect(hook.result.current.state).toMatchObject({ phase: "retry", message: "Couldn’t capture the painting." });
});

it.each([
  [new ConvexError({ code: "bad_crop" }), "The photo couldn’t be read. Try scanning the painting again."],
  [
    new Error("[CONVEX A(identify:identify)] [Request ID: a9bb5f3074b2cf1e] Server Error\n  Called by client"),
    "Something went wrong while identifying this painting.",
  ],
])("shows product copy instead of the server's message for %s", async (error, message) => {
  mockPipeline.mockRejectedValue(error);
  const hook = await renderHook(useCapture);
  await act(() => hook.result.current.captureManually(takePhoto));
  expect(hook.result.current.state).toMatchObject({ phase: "retry", message });
});

it("checks current reachability after processing, not the value at shutter press", async () => {
  const hook = await renderHook(useCapture);
  await act(() => hook.result.current.captureManually(takePhoto));
  const deps = mockPipeline.mock.calls[0][1] as CaptureDependencies;
  expect(deps.isOnline()).toBe(true);
  mockReachable = false;
  await hook.rerender(undefined);
  expect(deps.isOnline()).toBe(false);
});

it("invalidates pipeline persistence when focus is lost during venue lookup", async () => {
  const { promise, resolve } = Promise.withResolvers<object>();
  mockResolveVenue.mockReturnValue(promise);
  mockPipeline.mockImplementation(async (given: CaptureInput, deps: CaptureDependencies) => {
    await given.context;
    if (!deps.isCurrent?.()) throw new Error("Capture cancelled");
    return { kind: "queued", localId: "capture-uuid", timings: { total: 1 } };
  });
  const hook = await renderHook((props: { active: boolean; focused: boolean }) => useCapture(props), {
    initialProps: { active: true, focused: true },
  });
  let pending!: Promise<void>;
  await act(async () => {
    pending = hook.result.current.captureManually(takePhoto);
  });
  const deps = mockPipeline.mock.calls[0][1] as CaptureDependencies;
  expect(deps.isCurrent?.()).toBe(true);
  await hook.rerender({ active: false, focused: false });
  expect(deps.isCurrent?.()).toBe(false);
  await act(async () => {
    resolve({});
    await pending;
  });
  expect(mockPush).not.toHaveBeenCalled();
  expect(reportError).not.toHaveBeenCalled();
  expect(playErrorHaptic).not.toHaveBeenCalled();
  expect(mockRemoveCameraTempFile).toHaveBeenCalledWith("file:///photo.jpg");
});

it("holds the revealed artwork during slow recognition and navigates exactly once when ready", async () => {
  const { promise, resolve } = Promise.withResolvers<CaptureResult>();
  mockPipeline.mockImplementation(async (_input: CaptureInput, deps: CaptureDependencies) => {
    await deps.onPrepared?.(painting);
    return promise;
  });
  const hook = await renderHook(useCapture);
  let pending!: Promise<void>;
  await act(async () => {
    pending = hook.result.current.captureManually(takePhoto);
  });
  const { attempt } = hook.result.current.presentation!;
  await act(() => hook.result.current.completeReveal(attempt));
  expect(mockPush).not.toHaveBeenCalled();
  expect(mockRelease).not.toHaveBeenCalled();
  await act(async () => {
    resolve({ kind: "queued", localId: "offline", timings: { total: 1 } });
    await pending;
  });
  await act(() => hook.result.current.completeReveal(attempt));
  expect(mockPush).toHaveBeenCalledTimes(1);
  expect(mockPush).toHaveBeenCalledWith({
    pathname: "/result/[scanId]",
    params: { scanId: "local-offline" },
  });
  // The queue sends it later; its result loads like any earlier scan's.
  expect(handOffAnswer).not.toHaveBeenCalled();
  await hook.unmount();
  expect(mockRelease).toHaveBeenCalledTimes(1);
});

it("continues to the result after failed presentation decoding with one recognition request", async () => {
  mockImageLoad.mockRejectedValue(new Error("Decode failed"));
  const hook = await renderHook(useCapture);
  await act(() => hook.result.current.captureManually(takePhoto));
  expect(mockPush).toHaveBeenCalledTimes(1);
  expect(mockPipeline).toHaveBeenCalledTimes(1);
  expect(hook.result.current.presentation).toBeUndefined();
  expect(reportError).toHaveBeenCalledWith(new Error("Decode failed"), "capture.load_presentation", {
    level: "warning",
  });
});

it("retains a failed import when choosing another photo is canceled, and supports Use camera", async () => {
  mockPipeline.mockResolvedValue({
    kind: "retake",
    message: "Fit all corners",
    timings: { total: 1 },
  });
  mockPicker
    .mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: "file:///selected.jpg" }],
    })
    .mockResolvedValueOnce({ canceled: true });
  const hook = await renderHook(useCapture);
  await act(() => hook.result.current.importPhoto());
  expect(hook.result.current.presentation?.photoUri).toBe("file:///selected.jpg");
  expect(hook.result.current.state.phase).toBe("retry");
  await act(() => hook.result.current.importPhoto());
  expect(hook.result.current.presentation?.photoUri).toBe("file:///selected.jpg");
  expect(hook.result.current.state).toMatchObject({
    phase: "retry",
    source: "library",
    message: "Fit all corners",
  });
  expect(mockRemoveCameraTempFile).not.toHaveBeenCalled();
  await act(() => hook.result.current.useCamera());
  expect(hook.result.current.presentation).toBeUndefined();
  expect(hook.result.current.state.phase).toBe("searching");
});

it("defers navigation while backgrounded and resumes exactly once on return", async () => {
  const hook = await renderHook((props: { active: boolean; focused: boolean }) => useCapture(props), {
    initialProps: { active: true, focused: true },
  });
  await act(() => hook.result.current.captureManually(takePhoto));
  const { attempt } = hook.result.current.presentation!;
  await hook.rerender({ active: false, focused: true });
  await act(() => hook.result.current.completeReveal(attempt));
  expect(mockPush).not.toHaveBeenCalled();
  await hook.rerender({ active: true, focused: true });
  expect(mockPush).toHaveBeenCalledTimes(1);
});

it("drops presentation and old completion callbacks when a different screen takes focus", async () => {
  const hook = await renderHook((props: { active: boolean; focused: boolean }) => useCapture(props), {
    initialProps: { active: true, focused: true },
  });
  await act(() => hook.result.current.captureManually(takePhoto));
  const { attempt } = hook.result.current.presentation!;
  await hook.rerender({ active: false, focused: false });
  expect(mockRelease).toHaveBeenCalled();
  await hook.rerender({ active: true, focused: true });
  await act(() => hook.result.current.completeReveal(attempt));
  expect(mockPush).not.toHaveBeenCalled();
  expect(hook.result.current.state.phase).toBe("searching");
});

it("releases images and refuses old results after an owner change", async () => {
  const hook = await renderHook(useCapture);
  await act(() => hook.result.current.captureManually(takePhoto));
  const { attempt } = hook.result.current.presentation!;
  await act(() => switchOwner("user:someone-else", "other-scope"));
  expect(mockRelease).toHaveBeenCalled();
  expect(hook.result.current.presentation).toBeUndefined();
  await act(() => hook.result.current.completeReveal(attempt));
  expect(mockPush).not.toHaveBeenCalled();
  await act(() => switchOwner(anonymousOwner(), "test-scope"));
});

it("publishes and starts processing an imported photo before its EXIF venue lookup finishes", async () => {
  const { promise, resolve } = Promise.withResolvers<string>();
  mockPicker.mockResolvedValue({
    canceled: false,
    assets: [
      {
        uri: "file:///selected.jpg",
        exif: { GPSLatitude: 1, GPSLongitude: 2 },
      },
    ],
  });
  mockVenueIdAt.mockReturnValue(promise);
  const hook = await renderHook(useCapture);
  let pending: Promise<void> | undefined;
  await act(async () => {
    pending = hook.result.current.importPhoto();
  });
  expect(hook.result.current.presentation?.photoUri).toBe("file:///selected.jpg");
  expect(mockPipeline).toHaveBeenCalledTimes(1);
  await act(async () => {
    resolve("museum");
    await pending;
  });
});

it("keeps the artwork visible through the native result transition and releases it at transition end", async () => {
  const hook = await renderHook((props: { active: boolean; focused: boolean }) => useCapture(props), {
    initialProps: { active: true, focused: true },
  });
  await act(() => hook.result.current.captureManually(takePhoto));
  await act(() => hook.result.current.completeReveal(hook.result.current.presentation!.attempt));
  await hook.rerender({ active: false, focused: false });
  expect(mockRelease).not.toHaveBeenCalled();
  expect(hook.result.current.presentation?.crop).toBeDefined();
  await act(() => hook.result.current.endResultTransition());
  expect(mockRelease).toHaveBeenCalledTimes(1);
  expect(hook.result.current.presentation).toBeUndefined();
  await hook.rerender({ active: true, focused: true });
  expect(hook.result.current.state.phase).toBe("searching");
});

it("captures automatically with the detected corners and announces it", async () => {
  const announce = jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => {});
  const hook = await renderHook(useCapture);
  await act(async () => {
    const attempt = hook.result.current.controller.begin("camera", painting.corners)!;
    await hook.result.current.captureAutomatically(attempt, takePhoto);
  });
  expect(mockPipeline.mock.calls[0][0]).toMatchObject({
    photoUri: "file:///photo.jpg",
    quad: painting.corners,
    source: "camera",
  });
  expect(announce).toHaveBeenCalledWith("Artwork captured automatically.");
  expect(playLightHaptic).toHaveBeenCalledTimes(1);
});

it.each([
  ["a retake", async () => ({ kind: "retake", message: "Hold steady and try again", timings: { total: 1 } })],
  ["an error", async () => Promise.reject(new Error("Unable to correct the painting perspective"))],
])("returns a capture taken by holding the phone still to searching without a buzz after %s", async (_case, run) => {
  mockPipeline.mockImplementation(run);
  const hook = await renderHook(useCapture);
  await act(async () => {
    const attempt = hook.result.current.controller.begin("camera", null, true)!;
    await hook.result.current.captureAutomatically(attempt, takePhoto);
  });
  expect(mockPipeline.mock.calls[0][0]).toMatchObject({ quad: null, source: "camera" });
  expect(hook.result.current.state).toMatchObject({ phase: "searching", occupied: false, message: undefined });
  expect(hook.result.current.presentation).toBeUndefined();
  expect(playErrorHaptic).not.toHaveBeenCalled();
});

it("hands the turn of a photo taken with the phone turned to the crop and the reveal", async () => {
  const hook = await renderHook(useCapture);
  await act(async () => {
    const attempt = hook.result.current.controller.begin("camera", painting.corners)!;
    await hook.result.current.captureAutomatically(attempt, async () => ({ filePath: "/photo.jpg", turns: 3 }));
  });
  expect(mockPipeline.mock.calls[0][0]).toMatchObject({ quad: painting.corners, turns: 3 });
  expect(hook.result.current.presentation).toMatchObject({ painting, turns: 3 });
});

it("ignores the shutter while a capture is already running", async () => {
  const { promise, resolve: complete } = Promise.withResolvers<CaptureResult>();
  mockPipeline.mockReturnValue(promise);
  const hook = await renderHook(useCapture);
  const shutter = jest.fn(takePhoto);
  let pending!: Promise<void> | undefined;
  await act(async () => {
    pending = hook.result.current.captureManually(shutter);
  });
  await act(() => hook.result.current.captureManually(shutter));
  expect(shutter).toHaveBeenCalledTimes(1);
  expect(playLightHaptic).toHaveBeenCalledTimes(1);
  await act(async () => {
    complete({ kind: "queued", localId: "id", timings: { total: 1 } });
    await pending;
  });
});

it.each(["camera", "library"] as const)(
  "keeps the explicitly selected visit when capturing from %s",
  async (source) => {
    mockVisit.mockResolvedValue({
      localId: "chosen-visit",
      venueId: "chosen-museum",
      remoteVisitId: "remote-visit",
    });
    mockResolveVenue.mockResolvedValue({
      visitLocalId: "another-visit",
      venueId: "another-museum",
    });
    mockPicker.mockResolvedValue({
      canceled: false,
      assets: [{ uri: "file:///library.jpg" }],
    });
    const hook = await renderHook(() => useCapture({ visitLocalId: "chosen-visit" }));
    await act(async () => {
      if (source === "library") {
        await hook.result.current.importPhoto();
      } else {
        await hook.result.current.captureManually(takePhoto);
      }
    });
    expect(await pipelineInput()).toMatchObject({
      visitLocalId: "chosen-visit",
      venueId: "chosen-museum",
      visitId: "remote-visit",
      source,
    });
    expect(mockResolveVenue).not.toHaveBeenCalled();
  },
);

it("reports an unavailable visit before taking the photo instead of assigning the scan elsewhere", async () => {
  mockVisit.mockResolvedValue(undefined);
  const onVisitUnavailable = jest.fn();
  const shutter = jest.fn(takePhoto);
  const hook = await renderHook(() => useCapture({ visitLocalId: "missing-visit", onVisitUnavailable }));
  await act(() => hook.result.current.captureManually(shutter));
  expect(shutter).not.toHaveBeenCalled();
  expect(mockPipeline).not.toHaveBeenCalled();
  expect(onVisitUnavailable).toHaveBeenCalledTimes(1);
  expect(playLightHaptic).not.toHaveBeenCalled();
  expect(playErrorHaptic).toHaveBeenCalledTimes(1);
  expect(hook.result.current.state.message).toContain("This visit is no longer available.");
  expect(hook.result.current.state.rearm).toBe("shutter");
});

it.each(["retake", "error", "sent"])("releases the camera temporary file after %s", async (outcome) => {
  mockPipeline.mockImplementation(async () => {
    if (outcome === "error") throw new Error("Processing failed");
    return { kind: outcome, timings: { total: 1 } };
  });
  const hook = await renderHook(useCapture);
  await act(() => hook.result.current.captureManually(takePhoto));
  expect(mockRemoveCameraTempFile).toHaveBeenCalledWith(photoUri);
});

it("cleans a photo delivered after leaving the screen without starting processing", async () => {
  const { promise: photo, resolve: finish } = Promise.withResolvers<UprightPhoto>();
  const hook = await renderHook(useCapture);
  let pending: Promise<void> | undefined;
  await act(async () => {
    pending = hook.result.current.captureManually(() => photo);
  });
  await hook.unmount();
  await act(async () => {
    finish(await takePhoto());
    await pending;
  });
  expect(mockPipeline).not.toHaveBeenCalled();
  expect(mockRemoveCameraTempFile).toHaveBeenCalledWith(photoUri);
});

it("waits for processing to settle before cleaning an abandoned capture, and never opens its result", async () => {
  const { promise, resolve: finish } = Promise.withResolvers<CaptureResult>();
  mockPipeline.mockImplementation(async (_input: CaptureInput, deps: CaptureDependencies) => {
    await deps.onPrepared?.(painting);
    return promise;
  });
  const hook = await renderHook(useCapture);
  let pending: Promise<void> | undefined;
  await act(async () => {
    pending = hook.result.current.captureManually(takePhoto);
  });
  const { attempt } = hook.result.current.presentation!;
  await hook.unmount();
  expect(mockRemoveCameraTempFile).not.toHaveBeenCalled();
  await act(async () => {
    finish({ kind: "queued", localId: "id", timings: { total: 1 } });
    await pending;
  });
  hook.result.current.completeReveal(attempt);
  expect(mockPush).not.toHaveBeenCalled();
  expect(mockRemoveCameraTempFile).toHaveBeenCalledWith(photoUri);
});

describe("leaving Scan during an import", () => {
  const front = { active: true, focused: true };
  const away = { active: false, focused: false };
  const reads = {
    embedder: { embed: async () => new Float32Array([1]) },
    orb: { extract: async () => ({ descriptors: new ArrayBuffer(0), keypoints: new ArrayBuffer(0) }) },
  };
  const store = { enqueue: jest.fn(), recordResult: jest.fn(), requeue: jest.fn() };
  const triage = { check: jest.fn() };
  const pickPhoto = async () => ({ uri: "file:///library.jpg" });

  /** Runs the real pipeline over photos that are cropped once `cropped` resolves. */
  async function scanTab(cropped: Promise<void> = Promise.resolve()) {
    const { runCapture } = jest.requireActual<typeof import("./pipeline")>("./pipeline");
    const warper = {
      warpCandidates: async () => {
        await cropped;
        return { candidates: [painting] };
      },
    };
    mockPipeline.mockImplementation((input: CaptureInput, deps: CaptureDependencies, options: CaptureOptions) =>
      runCapture(input, { ...deps, ...reads, warper, triage, store }, options),
    );
    return renderHook((props: { active: boolean; focused: boolean }) => useCapture(props), { initialProps: front });
  }

  beforeEach(() => {
    jest.spyOn(console, "debug").mockImplementation(() => {});
    triage.check.mockResolvedValue({ ok: true });
    mockIdentify.mockResolvedValue(confidentScan);
    switchOwner(anonymousOwner(), "test-scope");
  });
  afterEach(() => jest.mocked(console.debug).mockRestore());

  it.each(["being loaded", "being cropped"])(
    "saves a photo left %s for Recent Scans without opening its result over the other screen",
    async (stage) => {
      const loaded = Promise.withResolvers<{ uri: string }>();
      const cropped = Promise.withResolvers<void>();
      const hook = await scanTab(cropped.promise);
      let importing: Promise<void> | undefined;
      await act(async () => {
        importing = hook.result.current.importPhoto(() => loaded.promise);
        if (stage === "being cropped") loaded.resolve(await pickPhoto());
      });
      await hook.rerender(away);
      await act(async () => {
        loaded.resolve(await pickPhoto());
        cropped.resolve();
        await importing;
      });
      expect(store.enqueue).toHaveBeenCalledTimes(1);
      expect(store.enqueue.mock.calls[0][0]).toMatchObject({ photoUri: "file:///library.jpg" });
      expect(store.recordResult).toHaveBeenCalledTimes(1);

      await hook.rerender(front);
      expect(mockPush).not.toHaveBeenCalled();
      expect(playSuccessHaptic).not.toHaveBeenCalled();
      expect(hook.result.current.state).toMatchObject({ phase: "searching", occupied: false });
      expect(hook.result.current.presentation).toBeUndefined();
    },
  );

  it("still shows the photo to someone back before it is saved, takes no second one, and opens its result", async () => {
    const cropped = Promise.withResolvers<void>();
    const hook = await scanTab(cropped.promise);
    let importing: Promise<void> | undefined;
    await act(async () => {
      importing = hook.result.current.importPhoto(pickPhoto);
    });
    await hook.rerender(away);
    await hook.rerender(front);
    expect(hook.result.current.state).toMatchObject({ phase: "processing", occupied: true, source: "library" });
    expect(hook.result.current.presentation?.photoUri).toBe("file:///library.jpg");
    const pickAnother = jest.fn(pickPhoto);
    await act(() => hook.result.current.importPhoto(pickAnother));
    expect(pickAnother).not.toHaveBeenCalled();

    await act(async () => {
      cropped.resolve();
      await importing;
    });
    await act(() => hook.result.current.completeReveal(hook.result.current.presentation!.attempt));
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(store.enqueue).toHaveBeenCalledTimes(1);
  });

  // Recent Scans can discard it from there, and a discarded scan must not open.
  it.each([
    ["before", 1],
    ["after", 0],
  ])("leaves an import saved %s leaving to Recent Scans even when it is identified back on Scan", async (_, saved) => {
    const identified = Promise.withResolvers<IdentifyResponse>();
    mockIdentify.mockReturnValue(identified.promise);
    const cropped = Promise.withResolvers<void>();
    if (saved) cropped.resolve();
    const hook = await scanTab(cropped.promise);
    let importing: Promise<void> | undefined;
    await act(async () => {
      importing = hook.result.current.importPhoto(pickPhoto);
    });
    expect(store.enqueue).toHaveBeenCalledTimes(saved);
    await hook.rerender(away);
    await act(async () => cropped.resolve());
    expect(store.enqueue).toHaveBeenCalledTimes(1);
    await hook.rerender(front);
    expect(hook.result.current.state.occupied).toBe(true);
    await act(async () => {
      identified.resolve(confidentScan);
      await importing;
    });
    expect(store.recordResult).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled();
    expect(hook.result.current.state).toMatchObject({ phase: "searching", occupied: false });
  });

  it.each([
    ["Hold steady and try again", async () => ({ ok: false, message: "Hold steady and try again" })],
    ["Couldn’t use that photo.", async () => Promise.reject(new Error("Decode failed"))],
  ])("keeps an import that failed behind another screen on Scan without a buzz: %s", async (message, check) => {
    triage.check.mockImplementation(check);
    const cropped = Promise.withResolvers<void>();
    const hook = await scanTab(cropped.promise);
    let importing: Promise<void> | undefined;
    await act(async () => {
      importing = hook.result.current.importPhoto(pickPhoto);
    });
    await hook.rerender(away);
    await act(async () => {
      cropped.resolve();
      await importing;
    });
    expect(playErrorHaptic).not.toHaveBeenCalled();
    await hook.rerender(front);
    expect(hook.result.current.state).toMatchObject({ phase: "retry", message });
    expect(hook.result.current.presentation?.photoUri).toBe("file:///library.jpg");

    await hook.rerender(away);
    await hook.rerender(front);
    expect(hook.result.current.state).toMatchObject({ phase: "searching", message: undefined });
  });

  it("drops the import when the account changes behind another screen", async () => {
    const cropped = Promise.withResolvers<void>();
    const hook = await scanTab(cropped.promise);
    let importing: Promise<void> | undefined;
    await act(async () => {
      importing = hook.result.current.importPhoto(pickPhoto);
    });
    await hook.rerender(away);
    await act(async () => {
      switchOwner("user:someone-else", "other-scope");
      cropped.resolve();
      await importing;
    });
    expect(store.enqueue).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
    await hook.rerender(front);
    expect(hook.result.current.state).toMatchObject({ phase: "searching", occupied: false });
    await act(() => switchOwner(anonymousOwner(), "test-scope"));
  });
});
