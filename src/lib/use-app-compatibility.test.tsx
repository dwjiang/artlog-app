import { act, renderHook } from "@testing-library/react-native";
import Constants from "expo-constants";
import { AppState, type AppStateStatus } from "react-native";

import { cacheMinimum, fetchMinimum, readCachedMinimum } from "./app-compatibility";
import { reportError } from "./observability";
import { useAppCompatibility } from "./use-app-compatibility";

jest.mock("expo-constants", () => ({ __esModule: true, default: { platform: { ios: { buildNumber: "10" } } } }));
jest.mock("./app-compatibility", () => ({
  readCachedMinimum: jest.fn(),
  fetchMinimum: jest.fn(),
  cacheMinimum: jest.fn(),
}));
jest.mock("./observability", () => ({ reportError: jest.fn() }));
let mockWatched: string | null | undefined;
let mockWatchError: Error | undefined;
let mockPushed: () => void;
const mockUnwatch = jest.fn();
jest.mock("./convex-client", () => ({
  convex: {
    watchQuery: () => ({
      onUpdate: (callback: () => void) => {
        mockPushed = callback;
        return mockUnwatch;
      },
      localQueryResult: () => {
        if (mockWatchError) throw mockWatchError;
        return mockWatched;
      },
    }),
  },
}));
const mockNetworkRemove = jest.fn();
let mockNetworkChanged: (state: { isConnected: boolean }) => void;
jest.mock("expo-network", () => ({
  addNetworkStateListener: (callback: typeof mockNetworkChanged) => {
    mockNetworkChanged = callback;
    return { remove: mockNetworkRemove };
  },
}));

const fetchMinimumMock = jest.mocked(fetchMinimum);
const readCacheMock = jest.mocked(readCachedMinimum);
let changeAppState: (state: AppStateStatus) => void;
const appStateRemove = jest.fn();

function pendingRequest() {
  return jest.fn(
    (signal: AbortSignal) =>
      new Promise<string | null>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  );
}

async function push(minimum: string | null) {
  await act(() => {
    mockWatched = minimum;
    mockPushed();
  });
}

async function backgroundThenReturn() {
  await act(() => {
    AppState.currentState = "background";
    changeAppState("background");
  });
  await act(() => {
    AppState.currentState = "active";
    changeAppState("active");
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  AppState.currentState = "active";
  Constants.platform!.ios!.buildNumber = "10";
  readCacheMock.mockResolvedValue(undefined);
  mockWatched = undefined;
  mockWatchError = undefined;
  fetchMinimumMock.mockReset().mockResolvedValue(null);
  jest.mocked(cacheMinimum).mockResolvedValue();
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, callback) => {
    changeAppState = callback;
    return { remove: appStateRemove };
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it("holds a launch with no saved answer until checked, then blocks an older build and caches the requirement", async () => {
  let finish!: (minimum: string) => void;
  fetchMinimumMock.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { result } = await renderHook(useAppCompatibility);
  expect(result.current).toEqual({ loading: true, updateRequired: false });
  await act(() => finish("11"));
  expect(result.current).toEqual({ loading: false, updateRequired: true });
  expect(cacheMinimum).toHaveBeenCalledWith("11");
});

it("opens once the first answer arrives, without waiting to save it", async () => {
  jest.mocked(cacheMinimum).mockReturnValue(new Promise(() => {}));
  const { result } = await renderHook(useAppCompatibility);
  expect(result.current).toEqual({ loading: false, updateRequired: false });
});

it("keeps a first launch's check running through a brief interruption", async () => {
  let finish!: (minimum: string) => void;
  fetchMinimumMock.mockImplementation(
    (signal) =>
      new Promise((resolve, reject) => {
        finish = resolve;
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  );
  const { result } = await renderHook(useAppCompatibility);
  const [signal] = fetchMinimumMock.mock.calls[0];
  await act(() => {
    AppState.currentState = "inactive";
    changeAppState("inactive");
  });
  await act(() => {
    AppState.currentState = "active";
    changeAppState("active");
  });
  expect(signal.aborted).toBe(false);
  expect(fetchMinimumMock).toHaveBeenCalledTimes(1);
  await act(() => finish("11"));
  expect(result.current).toEqual({ loading: false, updateRequired: true });
});

it("keeps a first launch waiting when it leaves before an answer, then checks again on return", async () => {
  fetchMinimumMock.mockImplementationOnce(pendingRequest()).mockResolvedValue("11");
  const { result } = await renderHook(useAppCompatibility);
  await act(() => {
    AppState.currentState = "background";
    changeAppState("background");
  });
  expect(fetchMinimumMock.mock.calls[0][0].aborted).toBe(true);
  expect(result.current).toEqual({ loading: true, updateRequired: false });
  await act(() => {
    AppState.currentState = "active";
    changeAppState("active");
  });
  expect(result.current).toEqual({ loading: false, updateRequired: true });
});

it("allows supported builds", async () => {
  fetchMinimumMock.mockResolvedValue("10");
  const { result } = await renderHook(useAppCompatibility);
  expect(result.current).toEqual({ loading: false, updateRequired: false });
});

it("opens at once with a saved answer, then blocks when the check finds a raised minimum", async () => {
  readCacheMock.mockResolvedValue(null);
  let finish!: (minimum: string) => void;
  fetchMinimumMock.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { result } = await renderHook(useAppCompatibility);
  expect(result.current).toEqual({ loading: false, updateRequired: false });
  await act(() => finish("11"));
  expect(result.current).toEqual({ loading: false, updateRequired: true });
  expect(cacheMinimum).toHaveBeenCalledWith("11");
});

it.each([null, "11"])("keeps saved minimum %s when the startup check times out", async (cached) => {
  readCacheMock.mockResolvedValue(cached);
  fetchMinimumMock.mockImplementation(pendingRequest());
  const { result } = await renderHook(useAppCompatibility);
  expect(result.current).toEqual({ loading: false, updateRequired: cached !== null });
  await act(() => jest.advanceTimersByTimeAsync(4_000));
  expect(result.current).toEqual({ loading: false, updateRequired: cached !== null });
  expect(reportError).not.toHaveBeenCalled();
  expect(cacheMinimum).not.toHaveBeenCalled();
});

it("opens a first launch without a connection once the check times out", async () => {
  fetchMinimumMock.mockImplementation(pendingRequest());
  const { result } = await renderHook(useAppCompatibility);
  expect(result.current.loading).toBe(true);
  await act(() => jest.advanceTimersByTimeAsync(4_000));
  expect(result.current).toEqual({ loading: false, updateRequired: false });
});

it("lets an upgraded build pass a cached requirement while offline", async () => {
  Constants.platform!.ios!.buildNumber = "11";
  readCacheMock.mockResolvedValue("11");
  fetchMinimumMock.mockImplementation(pendingRequest());
  const { result } = await renderHook(useAppCompatibility);
  await act(() => jest.advanceTimersByTimeAsync(4_000));
  expect(result.current.updateRequired).toBe(false);
});

it("rechecks on foreground and clears a rolled-back requirement", async () => {
  fetchMinimumMock.mockResolvedValueOnce("11").mockResolvedValue(null);
  const { result } = await renderHook(useAppCompatibility);
  expect(result.current.updateRequired).toBe(true);
  await backgroundThenReturn();
  expect(result.current).toEqual({ loading: false, updateRequired: false });
  expect(cacheMinimum).toHaveBeenLastCalledWith(null);
});

it("checks after reconnecting and periodically while active", async () => {
  const { result } = await renderHook(useAppCompatibility);
  fetchMinimumMock.mockResolvedValue("11");
  await act(() => mockNetworkChanged({ isConnected: true }));
  expect(result.current.updateRequired).toBe(true);
  fetchMinimumMock.mockResolvedValue(null);
  await act(() => jest.advanceTimersByTimeAsync(60_000));
  expect(result.current.updateRequired).toBe(false);
});

it("discards a stale response after backgrounding and a newer check", async () => {
  let finishOld!: (minimum: null) => void;
  fetchMinimumMock.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishOld = resolve;
      }),
  );
  fetchMinimumMock.mockResolvedValue("11");
  const { result } = await renderHook(useAppCompatibility);
  await backgroundThenReturn();
  expect(result.current.updateRequired).toBe(true);
  await act(() => finishOld(null));
  expect(result.current.updateRequired).toBe(true);
  expect(cacheMinimum).not.toHaveBeenCalledWith(null);
});

it.each([true, false])("uses the cached requirement on server failure with waitForCheck=%s", async (waitForCheck) => {
  const error = new Error("Invalid server configuration");
  readCacheMock.mockResolvedValue("11");
  fetchMinimumMock.mockRejectedValue(error);
  const { result } = await renderHook(() => useAppCompatibility({ waitForCheck }));
  expect(result.current).toEqual({ loading: false, updateRequired: true });
  expect(reportError).toHaveBeenCalledWith(error, "app-update.check");
});

it("cancels its request and removes listeners on unmount", async () => {
  fetchMinimumMock.mockImplementation(pendingRequest());
  const { unmount } = await renderHook(useAppCompatibility);
  const signal = fetchMinimumMock.mock.calls[0][0];
  await unmount();
  expect(signal.aborted).toBe(true);
  expect(mockUnwatch).toHaveBeenCalled();
  expect(mockNetworkRemove).toHaveBeenCalled();
  expect(appStateRemove).toHaveBeenCalled();
});

it("blocks an open app as soon as a raised minimum is pushed, before the next check", async () => {
  const { result } = await renderHook(useAppCompatibility);
  expect(result.current.updateRequired).toBe(false);
  await push("11");
  expect(result.current).toEqual({ loading: false, updateRequired: true });
  expect(cacheMinimum).toHaveBeenLastCalledWith("11");
  expect(fetchMinimumMock).toHaveBeenCalledTimes(1);
});

it("lets a pushed answer replace a check still in flight", async () => {
  fetchMinimumMock.mockImplementation(pendingRequest());
  const { result } = await renderHook(useAppCompatibility);
  expect(result.current.loading).toBe(true);
  await push("11");
  expect(result.current).toEqual({ loading: false, updateRequired: true });
  expect(fetchMinimumMock.mock.calls[0][0].aborted).toBe(true);
  expect(reportError).not.toHaveBeenCalled();
});

it("keeps a pushed answer over a saved one that loads later", async () => {
  let loadCache!: (minimum: null) => void;
  readCacheMock.mockImplementation(
    () =>
      new Promise((resolve) => {
        loadCache = resolve;
      }),
  );
  fetchMinimumMock.mockImplementation(pendingRequest());
  const { result } = await renderHook(useAppCompatibility);
  await push("11");
  await act(() => loadCache(null));
  expect(result.current.updateRequired).toBe(true);
});

it("can wait for the server even with a saved answer", async () => {
  readCacheMock.mockResolvedValue(null);
  let finish!: (minimum: string) => void;
  fetchMinimumMock.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { result } = await renderHook(() => useAppCompatibility({ waitForCheck: true }));
  expect(result.current).toEqual({ loading: true, updateRequired: false });
  await act(() => finish("11"));
  expect(result.current).toEqual({ loading: false, updateRequired: true });
});

it("reports a failed subscription and keeps the last answer", async () => {
  fetchMinimumMock.mockResolvedValue("11");
  const { result } = await renderHook(useAppCompatibility);
  mockWatchError = new Error("Server error");
  await act(() => mockPushed());
  expect(reportError).toHaveBeenCalledWith(mockWatchError, "app-update.watch");
  expect(result.current).toEqual({ loading: false, updateRequired: true });
});
