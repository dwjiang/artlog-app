import { act, renderHook } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";

import { reportError } from "@/lib/observability";

import { useLookAroundStill } from "./look-around-still";

const mockSnapshot = jest.fn<Promise<string | null>, [number, number, number, number]>();
jest.mock("../../../modules/look-around/src", () => ({
  ...jest.requireActual("../../../modules/look-around/src"),
  getLookAround: () => ({ snapshot: mockSnapshot, open: jest.fn() }),
}));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));

// Stills last the app session, so every test uses places of its own.
const place = (id: string, lat: number) => ({ id, lat, lng: -122.4 });

function pendingStills() {
  const pending = new Map<number, { resolve: (uri: string | null) => void; reject: (cause: unknown) => void }>();
  mockSnapshot.mockImplementation((lat) => new Promise((resolve, reject) => pending.set(lat, { resolve, reject })));
  return pending;
}

// The module listens from the moment it is imported.
const [[, appStateChanged]] = jest.mocked(AppState.addEventListener).mock.calls;
const enter = (state: AppStateStatus) =>
  act(async () => {
    Object.assign(AppState, { currentState: state });
    appStateChanged(state);
  });

const requestedLats = () => mockSnapshot.mock.calls.map(([lat]) => lat);

beforeEach(() => {
  mockSnapshot.mockReset();
  jest.mocked(reportError).mockClear();
});

it("renders two stills at a time and never asks for a place that stops being shown before its turn", async () => {
  const pending = pendingStills();
  const first = await renderHook(() => useLookAroundStill(place("first", 1), "small"));
  await renderHook(() => useLookAroundStill(place("second", 2), "small"));
  const scrolledAway = await renderHook(() => useLookAroundStill(place("scrolled-away", 3), "small"));
  await renderHook(() => useLookAroundStill(place("fourth", 4), "small"));
  expect(requestedLats()).toEqual([1, 2]);
  expect(first.result.current).toEqual({ uri: undefined, settled: false });

  await scrolledAway.unmount();
  await act(async () => pending.get(1)!.resolve("file:///first.jpg"));

  expect(first.result.current).toEqual({ uri: "file:///first.jpg", settled: true });
  expect(requestedLats()).toEqual([1, 2, 4]);
  await act(async () => {
    pending.get(2)!.resolve(null);
    pending.get(4)!.resolve(null);
  });
});

it("asks Apple once per place, including a place it has no imagery for", async () => {
  mockSnapshot.mockResolvedValue(null);
  const card = await renderHook(() => useLookAroundStill(place("no-imagery", 5), "small"));
  const page = await renderHook(() => useLookAroundStill(place("no-imagery", 5), "small"));

  expect(card.result.current).toEqual({ uri: undefined, settled: true });
  expect(page.result.current).toEqual({ uri: undefined, settled: true });
  expect(mockSnapshot).toHaveBeenCalledTimes(1);
});

it("tries again when the place is next shown after a failure, reporting only unexpected failures", async () => {
  mockSnapshot.mockRejectedValueOnce(Object.assign(new Error("Throttled"), { code: "ERR_LOOK_AROUND_THROTTLED" }));
  const throttled = await renderHook(() => useLookAroundStill(place("retried", 6), "small"));
  expect(throttled.result.current).toEqual({ uri: undefined, settled: true });
  expect(reportError).not.toHaveBeenCalled();
  await throttled.unmount();

  const failure = new Error("Snapshot failed");
  mockSnapshot.mockRejectedValueOnce(failure);
  const failed = await renderHook(() => useLookAroundStill(place("retried", 6), "small"));
  expect(reportError).toHaveBeenCalledWith(failure, "venue.look_around.still", { level: "warning" });
  await failed.unmount();

  mockSnapshot.mockResolvedValueOnce("file:///retried.jpg");
  const shown = await renderHook(() => useLookAroundStill(place("retried", 6), "small"));
  expect(shown.result.current).toEqual({ uri: "file:///retried.jpg", settled: true });
  expect(mockSnapshot).toHaveBeenCalledTimes(3);
});

it("keeps a large still apart from the small one, rendering each at its own size", async () => {
  mockSnapshot.mockImplementation(async (_lat, _lng, width) => `file:///still-${width}.jpg`);
  const row = await renderHook(() => useLookAroundStill(place("both-sizes", 7), "small"));
  const card = await renderHook(() => useLookAroundStill(place("both-sizes", 7), "large"));

  expect(row.result.current.uri).toBe("file:///still-400.jpg");
  expect(card.result.current.uri).toBe("file:///still-800.jpg");
  expect(mockSnapshot.mock.calls).toEqual([
    [7, -122.4, 400, 250],
    [7, -122.4, 800, 500],
  ]);
});

it("settles every subscriber after a shared failure and retries when another view mounts", async () => {
  const rejects: ((cause: unknown) => void)[] = [];
  mockSnapshot.mockImplementation(() => new Promise((_resolve, reject) => rejects.push(reject)));
  const museum = place("shared-failure", 12);
  const card = await renderHook(() => useLookAroundStill(museum, "large"));
  const page = await renderHook(() => useLookAroundStill(museum, "large"));
  const failure = new Error("Snapshot failed");

  await act(async () => {
    for (const reject of rejects) reject(failure);
  });

  expect(card.result.current).toEqual({ uri: undefined, settled: true });
  expect(page.result.current).toEqual(card.result.current);

  mockSnapshot.mockResolvedValueOnce("file:///shared-retry.jpg");
  const retry = await renderHook(() => useLookAroundStill(museum, "large"));
  expect(retry.result.current).toEqual({ uri: "file:///shared-retry.jpg", settled: true });
  expect(card.result.current).toEqual(retry.result.current);
  expect(page.result.current).toEqual(retry.result.current);
  expect(mockSnapshot).toHaveBeenCalledTimes(2);
  expect(reportError).toHaveBeenCalledTimes(1);
  expect(reportError).toHaveBeenCalledWith(failure, "venue.look_around.still", { level: "warning" });
});

it("keeps a queued request while another view still needs it", async () => {
  const pending = pendingStills();
  await renderHook(() => useLookAroundStill(place("queue-first", 13), "small"));
  await renderHook(() => useLookAroundStill(place("queue-second", 14), "small"));
  const museum = place("queue-shared", 15);
  const card = await renderHook(() => useLookAroundStill(museum, "large"));
  const page = await renderHook(() => useLookAroundStill(museum, "large"));

  await card.unmount();
  await act(async () => pending.get(13)!.resolve(null));
  expect(requestedLats()).toEqual([13, 14, 15]);
  await act(async () => {
    pending.get(14)!.resolve(null);
    pending.get(15)!.resolve("file:///queued.jpg");
  });
  expect(page.result.current).toEqual({ uri: "file:///queued.jpg", settled: true });
});

it("settles queued stills on a full disk, preserves in-flight images, and retries after the cooldown", async () => {
  const now = jest.spyOn(Date, "now").mockReturnValue(10_000);
  try {
    const pending = pendingStills();
    const first = await renderHook(() => useLookAroundStill(place("disk-first", 31), "small"));
    const second = await renderHook(() => useLookAroundStill(place("disk-second", 32), "small"));
    const queued = await renderHook(() => useLookAroundStill(place("disk-queued", 33), "small"));
    expect(requestedLats()).toEqual([31, 32]);

    const failure = Object.assign(
      new Error(
        "The iPhone has no room for a Look Around still\n→ Caused by: Die Datei „still.jpg“ kann nicht gesichert werden, da das Volume „Data“ voll ist.",
      ),
      { code: "ERR_LOOK_AROUND_STORAGE_FULL" },
    );
    await act(async () => pending.get(31)!.reject(failure));
    await act(async () => pending.get(32)!.resolve("file:///kept-still.jpg"));

    expect(first.result.current).toEqual({ uri: undefined, settled: true });
    expect(second.result.current).toEqual({ uri: "file:///kept-still.jpg", settled: true });
    expect(queued.result.current).toEqual({ uri: undefined, settled: true });
    expect(requestedLats()).toEqual([31, 32]);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Look Around still paused: insufficient storage",
        code: "ERR_LOOK_AROUND_STORAGE_FULL",
      }),
      "venue.look_around.still",
      { level: "warning" },
    );
    expect(JSON.stringify(jest.mocked(reportError).mock.calls)).not.toContain("still.jpg");

    const during = await renderHook(() => useLookAroundStill(place("disk-queued", 33), "small"));
    expect(during.result.current).toEqual({ uri: undefined, settled: true });
    expect(requestedLats()).toEqual([31, 32]);

    now.mockReturnValue(41_000);
    const retried = await renderHook(() => useLookAroundStill(place("disk-queued", 33), "small"));
    expect(requestedLats()).toEqual([31, 32, 33]);
    await act(async () => pending.get(33)!.resolve("file:///new-still.jpg"));
    expect(retried.result.current).toEqual({ uri: "file:///new-still.jpg", settled: true });
  } finally {
    now.mockRestore();
  }
});

it("gives up on stills that never arrive, settling their views and handing their slots to the next places", async () => {
  jest.useFakeTimers();
  try {
    const pending = pendingStills();
    const first = await renderHook(() => useLookAroundStill(place("hung-first", 41), "small"));
    await renderHook(() => useLookAroundStill(place("hung-second", 42), "small"));
    const queued = await renderHook(() => useLookAroundStill(place("hung-queued", 43), "small"));
    expect(requestedLats()).toEqual([41, 42]);

    await act(async () => jest.advanceTimersByTime(60_000));

    expect(first.result.current).toEqual({ uri: undefined, settled: true });
    expect(requestedLats()).toEqual([41, 42, 43]);
    expect(reportError).toHaveBeenCalledWith(
      expect.objectContaining({ name: "TimeoutError" }),
      "venue.look_around.still",
      {
        level: "warning",
      },
    );
    await act(async () => pending.get(43)!.resolve("file:///after-hang.jpg"));
    expect(queued.result.current).toEqual({ uri: "file:///after-hang.jpg", settled: true });
  } finally {
    jest.useRealTimers();
  }
});

it("starts a still over when the app comes back, and none while it is away, without reporting the interruption", async () => {
  jest.useFakeTimers();
  try {
    const pending = pendingStills();
    const interrupted = await renderHook(() => useLookAroundStill(place("interrupted", 51), "small"));
    const scrolledAway = await renderHook(() => useLookAroundStill(place("interrupted-unseen", 52), "small"));
    await enter("background");
    await renderHook(() => useLookAroundStill(place("shown-in-background", 53), "small"));
    await scrolledAway.unmount();
    await act(async () => jest.advanceTimersByTime(60_000));
    expect(requestedLats()).toEqual([51, 52]);
    expect(interrupted.result.current).toEqual({ uri: undefined, settled: false });

    await enter("active");
    expect(requestedLats()).toEqual([51, 52, 51, 53]);
    await act(async () => {
      pending.get(51)!.resolve("file:///started-over.jpg");
      pending.get(53)!.resolve(null);
    });
    expect(interrupted.result.current).toEqual({ uri: "file:///started-over.jpg", settled: true });
    expect(reportError).not.toHaveBeenCalled();
  } finally {
    await enter("active");
    jest.useRealTimers();
  }
});

it("settles a still whose request throws before it starts and keeps taking the next places", async () => {
  const failure = new Error("Look Around is unavailable");
  mockSnapshot
    .mockImplementationOnce(() => {
      throw failure;
    })
    .mockResolvedValueOnce("file:///after-throw.jpg");
  const broken = await renderHook(() => useLookAroundStill(place("throws", 44), "small"));
  const next = await renderHook(() => useLookAroundStill(place("after-throw", 45), "small"));

  expect(broken.result.current).toEqual({ uri: undefined, settled: true });
  expect(next.result.current).toEqual({ uri: "file:///after-throw.jpg", settled: true });
  expect(reportError).toHaveBeenCalledWith(failure, "venue.look_around.still", { level: "warning" });
});
