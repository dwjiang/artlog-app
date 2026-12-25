import { act, renderHook } from "@testing-library/react-native";
import Constants from "expo-constants";
import { AppState, type AppStateStatus } from "react-native";

import { type AppPolicy, cachePolicy, fetchPolicy, readCachedPolicy } from "./app-compatibility";
import { isFeatureOff, setFeaturesOff } from "./feature-switch";
import { reportError } from "./observability";
import { useAppCompatibility } from "./use-app-compatibility";

jest.mock("expo-constants", () => ({ __esModule: true, default: { platform: { ios: { buildNumber: "10" } } } }));
jest.mock("./app-compatibility", () => ({
  readCachedPolicy: jest.fn(),
  fetchPolicy: jest.fn(),
  cachePolicy: jest.fn(),
}));
jest.mock("./observability", () => ({ reportError: jest.fn() }));
const supported = (minimum: string | null = null): AppPolicy => ({ minimum, modelSupported: true });
const retiredModel = { minimum: null, modelSupported: false };
let mockWatched: AppPolicy | undefined;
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

const fetchPolicyMock = jest.mocked(fetchPolicy);
const readCacheMock = jest.mocked(readCachedPolicy);
let changeAppState: (state: AppStateStatus) => void;
const appStateRemove = jest.fn();

function pendingRequest() {
  return jest.fn(
    (signal: AbortSignal) =>
      new Promise<AppPolicy>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  );
}

async function pushPolicy(policy: AppPolicy) {
  await act(() => {
    mockWatched = policy;
    mockPushed();
  });
}

const push = (minimum: string | null) => pushPolicy(supported(minimum));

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
  setFeaturesOff(undefined);
  fetchPolicyMock.mockReset().mockResolvedValue(supported());
  jest.mocked(cachePolicy).mockResolvedValue();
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
  let finish!: (policy: AppPolicy) => void;
  fetchPolicyMock.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { result } = await renderHook(useAppCompatibility);
  expect(result.current).toEqual({ loading: true, updateRequired: false });
  await act(() => finish(supported("11")));
  expect(result.current).toEqual({ loading: false, updateRequired: true });
  expect(cachePolicy).toHaveBeenCalledWith(supported("11"));
});

it("opens once the first answer arrives, without waiting to save it", async () => {
  jest.mocked(cachePolicy).mockReturnValue(new Promise(() => {}));
  const { result } = await renderHook(useAppCompatibility);
  expect(result.current).toEqual({ loading: false, updateRequired: false });
});

it("keeps a first launch's check running through a brief interruption", async () => {
  let finish!: (policy: AppPolicy) => void;
  fetchPolicyMock.mockImplementation(
    (signal) =>
      new Promise((resolve, reject) => {
        finish = resolve;
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  );
  const { result } = await renderHook(useAppCompatibility);
  const [signal] = fetchPolicyMock.mock.calls[0];
  await act(() => {
    AppState.currentState = "inactive";
    changeAppState("inactive");
  });
  await act(() => {
    AppState.currentState = "active";
    changeAppState("active");
  });
  expect(signal.aborted).toBe(false);
  expect(fetchPolicyMock).toHaveBeenCalledTimes(1);
  await act(() => finish(supported("11")));
  expect(result.current).toEqual({ loading: false, updateRequired: true });
});

it("keeps a first launch waiting when it leaves before an answer, then checks again on return", async () => {
  fetchPolicyMock.mockImplementationOnce(pendingRequest()).mockResolvedValue(supported("11"));
  const { result } = await renderHook(useAppCompatibility);
  await act(() => {
    AppState.currentState = "background";
    changeAppState("background");
  });
  expect(fetchPolicyMock.mock.calls[0][0].aborted).toBe(true);
  expect(result.current).toEqual({ loading: true, updateRequired: false });
  await act(() => {
    AppState.currentState = "active";
    changeAppState("active");
  });
  expect(result.current).toEqual({ loading: false, updateRequired: true });
});

it("waits for recognition support before opening even with a cached pass and no build minimum", async () => {
  readCacheMock.mockResolvedValue(supported());
  mockWatched = supported();
  let finish!: (policy: AppPolicy) => void;
  fetchPolicyMock.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { result } = await renderHook(useAppCompatibility);
  expect(result.current).toEqual({ loading: true, updateRequired: false });
  await act(() => finish(retiredModel));
  expect(result.current).toEqual({ loading: false, updateRequired: true });
  expect(cachePolicy).toHaveBeenCalledWith(retiredModel);
});

it("keeps an unsupported model blocked through an offline launch, then accepts a rollback", async () => {
  readCacheMock.mockResolvedValue(retiredModel);
  fetchPolicyMock.mockImplementationOnce(pendingRequest()).mockResolvedValue(supported());
  const { result } = await renderHook(useAppCompatibility);
  await act(() => jest.advanceTimersByTimeAsync(4_000));
  expect(result.current).toEqual({ loading: false, updateRequired: true });
  await backgroundThenReturn();
  expect(result.current).toEqual({ loading: false, updateRequired: false });
});

it("blocks an open app immediately when the server retires its recognition model", async () => {
  const { result } = await renderHook(useAppCompatibility);
  expect(result.current.updateRequired).toBe(false);
  await act(() => {
    mockWatched = retiredModel;
    mockPushed();
  });
  expect(result.current.updateRequired).toBe(true);
  expect(cachePolicy).toHaveBeenLastCalledWith(retiredModel);
});

it.each([null, "11"])("keeps saved minimum %s when the startup check times out", async (cached) => {
  readCacheMock.mockResolvedValue(supported(cached));
  fetchPolicyMock.mockImplementation(pendingRequest());
  const { result } = await renderHook(useAppCompatibility);
  expect(result.current.loading || result.current.updateRequired).toBe(true);
  await act(() => jest.advanceTimersByTimeAsync(4_000));
  expect(result.current).toEqual({ loading: false, updateRequired: cached !== null });
  expect(reportError).not.toHaveBeenCalled();
  expect(cachePolicy).not.toHaveBeenCalled();
});

it("opens a first launch without a connection once the check times out", async () => {
  fetchPolicyMock.mockImplementation(pendingRequest());
  const { result } = await renderHook(useAppCompatibility);
  expect(result.current.loading).toBe(true);
  await act(() => jest.advanceTimersByTimeAsync(4_000));
  expect(result.current).toEqual({ loading: false, updateRequired: false });
});

it("lets an upgraded build pass a cached requirement while offline", async () => {
  Constants.platform!.ios!.buildNumber = "11";
  readCacheMock.mockResolvedValue(supported("11"));
  fetchPolicyMock.mockImplementation(pendingRequest());
  const { result } = await renderHook(useAppCompatibility);
  await act(() => jest.advanceTimersByTimeAsync(4_000));
  expect(result.current.updateRequired).toBe(false);
});

it("rechecks on foreground and clears a rolled-back requirement", async () => {
  fetchPolicyMock.mockResolvedValueOnce(supported("11")).mockResolvedValue(supported());
  const { result } = await renderHook(useAppCompatibility);
  expect(result.current.updateRequired).toBe(true);
  await backgroundThenReturn();
  expect(result.current).toEqual({ loading: false, updateRequired: false });
  expect(cachePolicy).toHaveBeenLastCalledWith(supported());
});

it("checks after reconnecting and periodically while active", async () => {
  const { result } = await renderHook(useAppCompatibility);
  fetchPolicyMock.mockResolvedValue(supported("11"));
  await act(() => mockNetworkChanged({ isConnected: true }));
  expect(result.current.updateRequired).toBe(true);
  fetchPolicyMock.mockResolvedValue(supported());
  await act(() => jest.advanceTimersByTimeAsync(60_000));
  expect(result.current.updateRequired).toBe(false);
});

it("discards a stale response after backgrounding and a newer check", async () => {
  let finishOld!: (policy: AppPolicy) => void;
  fetchPolicyMock.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishOld = resolve;
      }),
  );
  fetchPolicyMock.mockResolvedValue(supported("11"));
  const { result } = await renderHook(useAppCompatibility);
  await backgroundThenReturn();
  expect(result.current.updateRequired).toBe(true);
  await act(() => finishOld(supported()));
  expect(result.current.updateRequired).toBe(true);
  expect(cachePolicy).not.toHaveBeenCalledWith(supported());
});

it("uses the cached requirement on server failure", async () => {
  const error = new Error("Invalid server configuration");
  readCacheMock.mockResolvedValue(supported("11"));
  fetchPolicyMock.mockRejectedValue(error);
  const { result } = await renderHook(useAppCompatibility);
  expect(result.current).toEqual({ loading: false, updateRequired: true });
  expect(reportError).toHaveBeenCalledWith(error, "app-update.check");
});

it("cancels its request and removes listeners on unmount", async () => {
  fetchPolicyMock.mockImplementation(pendingRequest());
  const { unmount } = await renderHook(useAppCompatibility);
  const signal = fetchPolicyMock.mock.calls[0][0];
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
  expect(cachePolicy).toHaveBeenLastCalledWith(supported("11"));
  expect(fetchPolicyMock).toHaveBeenCalledTimes(1);
});

it("lets a pushed answer replace a check still in flight", async () => {
  fetchPolicyMock.mockImplementation(pendingRequest());
  const { result } = await renderHook(useAppCompatibility);
  expect(result.current.loading).toBe(true);
  await push("11");
  expect(result.current).toEqual({ loading: false, updateRequired: true });
  expect(fetchPolicyMock.mock.calls[0][0].aborted).toBe(true);
  expect(reportError).not.toHaveBeenCalled();
});

it("keeps a pushed answer over a saved one that loads later", async () => {
  let loadCache!: (policy: AppPolicy) => void;
  readCacheMock.mockImplementation(
    () =>
      new Promise((resolve) => {
        loadCache = resolve;
      }),
  );
  fetchPolicyMock.mockImplementation(pendingRequest());
  const { result } = await renderHook(useAppCompatibility);
  await pushPolicy({ ...supported("11"), off: ["guideStreaming"] });
  await act(() => loadCache({ ...supported(), off: [] }));
  expect(result.current.updateRequired).toBe(true);
  expect(isFeatureOff("guideStreaming")).toBe(true);
});

it("reports a failed subscription and keeps the last answer", async () => {
  fetchPolicyMock.mockResolvedValue(supported("11"));
  const { result } = await renderHook(useAppCompatibility);
  mockWatchError = new Error("Server error");
  await act(() => mockPushed());
  expect(reportError).toHaveBeenCalledWith(mockWatchError, "app-update.watch");
  expect(result.current).toEqual({ loading: false, updateRequired: true });
});

it("knows which features are off by the time the app opens, and follows a pushed change", async () => {
  fetchPolicyMock.mockResolvedValue({ ...supported(), off: ["guideStreaming", "someLaterFeature"] });
  const seenOpen: boolean[][] = [];
  const { result } = await renderHook(() => {
    const compatibility = useAppCompatibility();
    if (!compatibility.loading) seenOpen.push([isFeatureOff("guideStreaming"), isFeatureOff("modelLoadAhead")]);
    return compatibility;
  });
  expect(seenOpen[0]).toEqual([true, false]);

  await pushPolicy({ ...supported(), off: ["modelLoadAhead"] });
  expect([isFeatureOff("guideStreaming"), isFeatureOff("modelLoadAhead")]).toEqual([false, true]);
  await pushPolicy({ ...supported(), off: [] });
  expect([isFeatureOff("guideStreaming"), isFeatureOff("modelLoadAhead")]).toEqual([false, false]);
  expect(cachePolicy).toHaveBeenLastCalledWith({ ...supported(), off: [] });
  expect(result.current).toEqual({ loading: false, updateRequired: false });
});

it.each([undefined, null, "modelLoadAhead", { guideStreaming: true }])(
  "opens the app with every switched feature off when the server's list is %p",
  async (off) => {
    setFeaturesOff([]);
    fetchPolicyMock.mockResolvedValue({ ...supported(), off });
    const { result } = await renderHook(useAppCompatibility);
    expect(result.current).toEqual({ loading: false, updateRequired: false });
    expect([isFeatureOff("guideStreaming"), isFeatureOff("modelLoadAhead")]).toEqual([true, true]);
    expect(reportError).not.toHaveBeenCalled();
  },
);

it("uses the saved list offline, and keeps every feature off when no list was saved", async () => {
  fetchPolicyMock.mockRejectedValue(new Error("Network request failed"));
  readCacheMock.mockResolvedValue(supported());
  const first = await renderHook(useAppCompatibility);
  expect(first.result.current).toEqual({ loading: false, updateRequired: false });
  expect([isFeatureOff("guideStreaming"), isFeatureOff("modelLoadAhead")]).toEqual([true, true]);
  await first.unmount();

  readCacheMock.mockResolvedValue({ ...supported(), off: ["guideStreaming"] });
  await renderHook(useAppCompatibility);
  expect([isFeatureOff("guideStreaming"), isFeatureOff("modelLoadAhead")]).toEqual([true, false]);
});
