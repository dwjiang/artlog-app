import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { Ref } from "react";

import { addBreadcrumb, reportError } from "@/lib/observability";

import { TapToFocusCamera } from "./tap-to-focus-camera";

const mockFocusTo = jest.fn(async () => {});
const mockResetFocus = jest.fn(async () => {});
let mockCameraError: ((error: Error) => void) | undefined;
const mockDevices = jest.fn(() => [{ position: "back", id: "private-camera-id", localizedName: "private-name" }]);
let mockSubjectAreaChanged: (() => void) | undefined;
let mockStarted: (() => void) | undefined;
let mockStopped: (() => void) | undefined;
let mockInterrupted: ((reason: string) => void) | undefined;
let mockCameraDevices: {
  position: string;
  type: string;
  zoomLensSwitchFactors: number[];
  physicalDevices: { type: string; supportsFocusMetering: boolean }[];
}[] = [];
let mockOpened: { device: unknown; zoom?: number } | undefined;

jest.mock("@/lib/observability", () => ({ reportError: jest.fn(), addBreadcrumb: jest.fn() }));

jest.mock("react-native-vision-camera", () => ({
  getAllCameraDevices: () => mockDevices(),
  useCameraDevices: () => mockCameraDevices,
  VisionCamera: { cameraPermissionStatus: "authorized" },
  Camera: ({
    ref,
    device,
    zoom,
    onSubjectAreaChanged,
    onError,
    onStarted,
    onStopped,
    onInterruptionStarted,
  }: {
    ref: Ref<unknown>;
    device: unknown;
    zoom?: number;
    onSubjectAreaChanged?: () => void;
    onError?: (error: Error) => void;
    onStarted?: () => void;
    onStopped?: () => void;
    onInterruptionStarted?: (reason: string) => void;
  }) => {
    mockOpened = { device, zoom };
    mockCameraError = onError;
    mockSubjectAreaChanged = onSubjectAreaChanged;
    mockStarted = onStarted;
    mockStopped = onStopped;
    mockInterrupted = onInterruptionStarted;
    jest
      .requireActual<typeof import("react")>("react")
      .useImperativeHandle(ref, () => ({ focusTo: mockFocusTo, resetFocus: mockResetFocus }));
    return null;
  },
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockCameraDevices = [];
});

async function tap(x: number, y: number) {
  await fireEvent.press(screen.getByTestId("camera-preview"), { nativeEvent: { locationX: x, locationY: y } });
}

function pendingFocus() {
  let reject!: (error: Error) => void;
  mockFocusTo.mockImplementationOnce(
    () =>
      new Promise<void>((_, rejectPromise) => {
        reject = rejectPromise;
      }),
  );
  return { reject: (error: Error) => reject(error) };
}

it("focuses where the preview is tapped and holds that point", async () => {
  await render(<TapToFocusCamera isActive />);

  await tap(120, 340);

  expect(mockFocusTo).toHaveBeenCalledWith({ x: 120, y: 340 }, { autoResetAfter: null });
});

describe("the lens it opens", () => {
  const wideLens = { type: "wide-angle", supportsFocusMetering: true };
  const ultraWideLens = { type: "ultra-wide-angle", supportsFocusMetering: true };
  const fixedFocusUltraWideLens = { type: "ultra-wide-angle", supportsFocusMetering: false };
  const teleLens = { type: "telephoto", supportsFocusMetering: true };
  const wide = { position: "back", type: "wide-angle", zoomLensSwitchFactors: [], physicalDevices: [] };
  const dual = { position: "back", type: "dual", zoomLensSwitchFactors: [2], physicalDevices: [wideLens, teleLens] };
  const dualWide = {
    position: "back",
    type: "dual-wide",
    zoomLensSwitchFactors: [2],
    physicalDevices: [ultraWideLens, wideLens],
  };
  const triple = {
    position: "back",
    type: "triple",
    zoomLensSwitchFactors: [2, 6],
    physicalDevices: [ultraWideLens, wideLens, teleLens],
  };
  const frontDualWide = { ...dualWide, position: "front" };
  const fixedFocusDualWide = { ...dualWide, physicalDevices: [fixedFocusUltraWideLens, wideLens] };

  it.each([
    ["the dual-wide camera before the triple camera", [wide, triple, dualWide], dualWide],
    ["the triple camera without a dual-wide camera", [wide, dual, triple], triple],
  ])("can hand close subjects to the ultra-wide, at the main lens's view: %s", async (_, devices, expected) => {
    mockCameraDevices = devices;
    await render(<TapToFocusCamera isActive />);

    expect(mockOpened).toEqual({ device: expected, zoom: 2 });
  });

  it.each([
    ["without a back ultra-wide", [wide, dual, frontDualWide]],
    ["whose ultra-wide cannot focus", [wide, dual, fixedFocusDualWide]],
  ])("is the main back lens on phones %s", async (_, devices) => {
    mockCameraDevices = devices;
    await render(<TapToFocusCamera isActive />);

    expect(mockOpened).toEqual({ device: "back", zoom: undefined });
  });
});

it("ignores taps while the camera is stopped", async () => {
  await render(<TapToFocusCamera isActive={false} />);

  await tap(120, 340);

  expect(mockFocusTo).not.toHaveBeenCalled();
});

it("returns to automatic focus once the view moves on from a tapped point", async () => {
  await render(<TapToFocusCamera isActive />);

  await act(() => mockSubjectAreaChanged?.());
  expect(mockResetFocus).not.toHaveBeenCalled();

  await tap(120, 340);
  await act(() => mockSubjectAreaChanged?.());
  expect(mockResetFocus).toHaveBeenCalledTimes(1);

  await act(() => mockSubjectAreaChanged?.());
  expect(mockResetFocus).toHaveBeenCalledTimes(1);
});

it("restores continuous autofocus when the current metering request times out", async () => {
  mockFocusTo.mockRejectedValueOnce(new Error("The metering operation has timeouted!"));
  await render(<TapToFocusCamera isActive />);

  await tap(120, 340);

  expect(mockResetFocus).toHaveBeenCalledTimes(1);
  expect(reportError).not.toHaveBeenCalled();
  await act(() => mockSubjectAreaChanged?.());
  expect(mockResetFocus).toHaveBeenCalledTimes(1);
});

it("ignores a native metering cancellation without resetting or reporting it", async () => {
  mockFocusTo.mockRejectedValueOnce(new Error("The metering operation has been canceled!"));
  await render(<TapToFocusCamera isActive />);

  await tap(120, 340);

  expect(mockResetFocus).not.toHaveBeenCalled();
  expect(reportError).not.toHaveBeenCalled();
});

it.each(["The metering operation has been canceled!", "The metering operation has timeouted!"])(
  "keeps a newer tap focused when an earlier request rejects: %s",
  async (message) => {
    const first = pendingFocus();
    await render(<TapToFocusCamera isActive />);
    await tap(120, 340);
    await tap(240, 180);

    await act(() => first.reject(new Error(message)));

    expect(mockResetFocus).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
    await act(() => mockSubjectAreaChanged?.());
    expect(mockResetFocus).toHaveBeenCalledTimes(1);
  },
);

it("does not reset again when a subject-area reset cancels pending metering", async () => {
  const request = pendingFocus();
  await render(<TapToFocusCamera isActive />);
  await tap(120, 340);
  await act(() => mockSubjectAreaChanged?.());

  await act(() => request.reject(new Error("The metering operation has been canceled!")));

  expect(mockResetFocus).toHaveBeenCalledTimes(1);
  expect(reportError).not.toHaveBeenCalled();
});

it("ignores a pending timeout after the camera stops and restarts", async () => {
  const request = pendingFocus();
  const { rerender } = await render(<TapToFocusCamera isActive />);
  await tap(120, 340);
  await rerender(<TapToFocusCamera isActive={false} />);
  await rerender(<TapToFocusCamera isActive />);

  await act(() => request.reject(new Error("The metering operation has timeouted!")));

  expect(mockResetFocus).not.toHaveBeenCalled();
  expect(reportError).not.toHaveBeenCalled();
});

it("returns to automatic focus each time the camera starts, dropping a point tapped before it stopped", async () => {
  const { rerender } = await render(<TapToFocusCamera isActive />);
  await act(() => mockStarted?.());
  expect(mockResetFocus).toHaveBeenCalledTimes(1);

  await tap(120, 340);
  await rerender(<TapToFocusCamera isActive={false} />);
  await rerender(<TapToFocusCamera isActive />);
  await act(() => mockStarted?.());
  expect(mockResetFocus).toHaveBeenCalledTimes(2);

  await act(() => mockSubjectAreaChanged?.());
  expect(mockResetFocus).toHaveBeenCalledTimes(2);
});

it("ignores a pending failure after unmounting", async () => {
  const request = pendingFocus();
  const { unmount } = await render(<TapToFocusCamera isActive />);
  await tap(120, 340);
  await unmount();

  await act(() => request.reject(new Error("Camera is not yet ready!")));

  expect(mockResetFocus).not.toHaveBeenCalled();
  expect(reportError).not.toHaveBeenCalled();
});

it("reports unexpected metering errors and restores automatic focus", async () => {
  const error = new Error("Could not lock camera configuration");
  mockFocusTo.mockRejectedValueOnce(error);
  await render(<TapToFocusCamera isActive />);

  await tap(120, 340);

  expect(reportError).toHaveBeenCalledWith(error, "camera.focus");
  expect(mockResetFocus).toHaveBeenCalledTimes(1);
});

it("reports a failed automatic-focus reset without rejecting the interaction", async () => {
  const error = new Error("Could not reset focus");
  mockFocusTo.mockRejectedValueOnce(new Error("The metering operation has timeouted!"));
  mockResetFocus.mockRejectedValueOnce(error);
  await render(<TapToFocusCamera isActive />);

  await tap(120, 340);

  expect(reportError).toHaveBeenCalledWith(error, "camera.reset_focus");
});

it("records bounded camera discovery evidence before forwarding the original failure", async () => {
  const error = new Error("native failure");
  const onError = jest.fn(() => expect(addBreadcrumb).toHaveBeenCalled());
  await render(<TapToFocusCamera isActive onError={onError} />);
  await act(() => mockCameraError?.(error));
  expect(onError).toHaveBeenCalledWith(error);
  expect(addBreadcrumb).toHaveBeenCalledWith(
    "camera.failure_snapshot",
    expect.objectContaining({
      requested_position: "back",
      requested_active: true,
      permission: "authorized",
      discovery_source: "cached_non_atomic",
      last_session_event: "none",
      cached_device_count: 1,
      cached_back_count: 1,
    }),
  );
  expect(JSON.stringify(jest.mocked(addBreadcrumb).mock.calls)).not.toMatch(
    /private-camera-id|private-name|native failure/,
  );
});

it("records the last observed session callback without treating requested activity as native state", async () => {
  const error = new Error("private native failure");
  const onStarted = jest.fn();
  const onStopped = jest.fn();
  const onError = jest.fn();
  const view = await render(
    <TapToFocusCamera isActive onStarted={onStarted} onStopped={onStopped} onError={onError} />,
  );
  await act(() => mockStarted?.());
  await act(() => mockCameraError?.(error));
  expect(addBreadcrumb).toHaveBeenLastCalledWith(
    "camera.failure_snapshot",
    expect.objectContaining({ last_session_event: "started" }),
  );
  expect(onStarted).toHaveBeenCalledTimes(1);
  await act(() => mockStopped?.());
  await view.rerender(
    <TapToFocusCamera isActive={false} onStarted={onStarted} onStopped={onStopped} onError={onError} />,
  );
  await view.rerender(<TapToFocusCamera isActive onStarted={onStarted} onStopped={onStopped} onError={onError} />);
  await act(() => mockCameraError?.(error));
  expect(addBreadcrumb).toHaveBeenLastCalledWith(
    "camera.failure_snapshot",
    expect.objectContaining({ requested_active: true, last_session_event: "stopped" }),
  );
  expect(onStopped).toHaveBeenCalledTimes(1);
  expect(onError.mock.calls).toEqual([[error], [error]]);
  expect(
    jest.mocked(addBreadcrumb).mock.calls.filter(([operation]) => operation === "camera.failure_snapshot"),
  ).toHaveLength(2);
  expect(JSON.stringify(jest.mocked(addBreadcrumb).mock.calls)).not.toMatch(/private/);
});

it("reports a started session as stopped when the preview unmounts, since the native stop arrives after its listeners go", async () => {
  const onStopped = jest.fn();
  const started = await render(<TapToFocusCamera isActive onStopped={onStopped} />);
  await act(() => mockStarted?.());
  await started.unmount();
  expect(onStopped).toHaveBeenCalledTimes(1);

  const neverStarted = await render(<TapToFocusCamera isActive onStopped={onStopped} />);
  await neverStarted.unmount();
  expect(onStopped).toHaveBeenCalledTimes(1);
});

it("distinguishes an empty cached device list without preventing error handling", async () => {
  mockDevices.mockReturnValueOnce([]);
  const onError = jest.fn();
  await render(<TapToFocusCamera isActive={false} onError={onError} />);
  await act(() => mockCameraError?.(new Error("missing camera")));
  expect(addBreadcrumb).toHaveBeenCalledWith(
    "camera.failure_snapshot",
    expect.objectContaining({
      requested_active: false,
      cached_device_count: 0,
      discovery_source: "cached_non_atomic",
    }),
  );
  expect(onError).toHaveBeenCalledTimes(1);
});

it("preserves camera failure handling when native discovery fails", async () => {
  mockDevices.mockImplementationOnce(() => {
    throw new Error("discovery failed");
  });
  const onError = jest.fn();
  const error = new Error("original");
  await render(<TapToFocusCamera isActive onError={onError} />);
  await act(() => mockCameraError?.(error));
  expect(onError).toHaveBeenCalledWith(error);
});

it("preserves the original error when telemetry fails", async () => {
  const onError = jest.fn();
  const error = new Error("original");
  await render(<TapToFocusCamera isActive onError={onError} />);
  jest.mocked(addBreadcrumb).mockImplementationOnce(() => {
    throw new Error("telemetry");
  });
  await act(() => mockCameraError?.(error));
  expect(onError).toHaveBeenCalledWith(error);
});

describe("a camera that never starts", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("is reported once with the interruption that held it, and a started camera is not", async () => {
    const onInterruptionStarted = jest.fn();
    const view = await render(<TapToFocusCamera isActive onInterruptionStarted={onInterruptionStarted} />);
    await act(async () => mockInterrupted?.("video-device-in-use-by-another-client"));
    expect(onInterruptionStarted).toHaveBeenCalledWith("video-device-in-use-by-another-client");
    expect(addBreadcrumb).toHaveBeenCalledWith("camera.interrupted", {
      reason: "video-device-in-use-by-another-client",
    });
    await act(() => jest.advanceTimersByTimeAsync(8_000));
    expect(reportError).toHaveBeenCalledWith(expect.any(Error), "camera.start_stalled", {
      level: "warning",
      data: expect.objectContaining({ interruption: "video-device-in-use-by-another-client", limit_ms: 8_000 }),
    });
    jest.mocked(reportError).mockClear();
    await view.rerender(<TapToFocusCamera isActive={false} />);
    await view.rerender(<TapToFocusCamera isActive />);
    await act(async () => mockStarted?.());
    await act(() => jest.advanceTimersByTimeAsync(8_000));
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe("camera lifecycle diagnostics", () => {
  it("records mount, requested-active changes and unmount without duplicate render entries", async () => {
    const view = await render(<TapToFocusCamera isActive />);
    await view.rerender(<TapToFocusCamera isActive />);
    await view.rerender(<TapToFocusCamera isActive={false} />);
    await view.rerender(<TapToFocusCamera isActive />);
    await view.unmount();

    expect(jest.mocked(addBreadcrumb).mock.calls).toEqual([
      ["camera.mounted"],
      ["camera.active_requested", { requested_active: true }],
      ["camera.active_requested", { requested_active: false }],
      ["camera.active_requested", { requested_active: true }],
      ["camera.unmounted"],
    ]);
  });

  it("records inactive mounts and remounts without device or output details", async () => {
    const first = await render(<TapToFocusCamera isActive={false} />);
    await first.unmount();
    const second = await render(<TapToFocusCamera isActive={false} />);
    await second.unmount();

    expect(jest.mocked(addBreadcrumb).mock.calls).toEqual([
      ["camera.mounted"],
      ["camera.active_requested", { requested_active: false }],
      ["camera.unmounted"],
      ["camera.mounted"],
      ["camera.active_requested", { requested_active: false }],
      ["camera.unmounted"],
    ]);
    expect(mockDevices).not.toHaveBeenCalled();
  });
});
