import { act, renderHook } from "@testing-library/react-native";

import { IDENTIFY_STALL_MS } from "@/lib/capture/stages";
import { reportIfStalled } from "@/lib/stall-report";

import type { Id } from "../../../convex/_generated/dataModel";
import { useIdentifyStalled, useScan } from "./use-scan";

let mockScan: unknown;
let mockNetwork = { isConnected: true, isInternetReachable: true };
let mockWatched: Promise<unknown> | undefined;

jest.mock("convex/react", () => ({ useQueries: () => ({ scan: mockScan }) }));
jest.mock("expo-network", () => ({ useNetworkState: () => mockNetwork }));
jest.mock("@/lib/use-device-ready", () => ({ useDeviceReady: () => true }));
jest.mock("@/lib/convex-connection", () => ({ connectionDiagnostics: () => ({ ws_connected: false }) }));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));
jest.mock("@/lib/stall-report", () => ({
  reportIfStalled: jest.fn((task: Promise<unknown>) => {
    mockWatched = task;
    return task;
  }),
}));

const scanId = "scan-1" as Id<"scans">;

beforeEach(() => {
  jest.clearAllMocks();
  mockScan = undefined;
  mockWatched = undefined;
  mockNetwork = { isConnected: true, isInternetReachable: true };
});

it("watches a scan that has not arrived while online, and stops once it does", async () => {
  const hook = await renderHook(() => useScan(scanId));
  expect(reportIfStalled).toHaveBeenCalledWith(expect.any(Promise), "result.load_scan_stalled", 10_000, {
    requiresNetwork: true,
    data: expect.any(Function),
  });
  const data = jest.mocked(reportIfStalled).mock.calls[0][3]!.data!;
  expect(data()).toEqual({ device_ready: true, ws_connected: false });
  let settled = false;
  void mockWatched!.then(() => {
    settled = true;
  });
  mockScan = { status: "identified" };
  await hook.rerender(undefined);
  await Promise.resolve();
  expect(settled).toBe(true);
});

it("does not watch while offline, where waiting is expected", async () => {
  mockNetwork = { isConnected: false, isInternetReachable: false };
  await renderHook(() => useScan(scanId));
  expect(reportIfStalled).not.toHaveBeenCalled();
});

it("watches a scan the server is still identifying, and stops once it has a result", async () => {
  mockScan = { status: "pending" };
  const hook = await renderHook(() => useScan(scanId));
  expect(reportIfStalled).toHaveBeenCalledTimes(1);
  expect(reportIfStalled).toHaveBeenCalledWith(expect.any(Promise), "result.scan_pending_stalled", 20_000, {
    requiresNetwork: true,
    data: expect.any(Function),
  });
  let settled = false;
  void mockWatched!.then(() => {
    settled = true;
  });
  mockScan = { status: "identified" };
  await hook.rerender(undefined);
  await Promise.resolve();
  expect(settled).toBe(true);
  expect(reportIfStalled).toHaveBeenCalledTimes(1);
});

it("moves from watching the load to watching identification when a pending scan arrives", async () => {
  const hook = await renderHook(() => useScan(scanId));
  const loading = mockWatched!;
  let loaded = false;
  void loading.then(() => {
    loaded = true;
  });
  mockScan = { status: "pending" };
  await hook.rerender(undefined);
  await Promise.resolve();
  expect(loaded).toBe(true);
  expect(jest.mocked(reportIfStalled).mock.calls.map((call) => call[1])).toEqual([
    "result.load_scan_stalled",
    "result.scan_pending_stalled",
  ]);
});

it("does not watch a scan that has a result", async () => {
  mockScan = { status: "failed" };
  await renderHook(() => useScan(scanId));
  mockScan = null;
  await renderHook(() => useScan(scanId));
  expect(reportIfStalled).not.toHaveBeenCalled();
});

describe("a scan the server keeps identifying", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  type Props = { current: { status: string } };
  const watch = (scan: Props["current"]) =>
    renderHook<boolean, Props>(({ current }) => useIdentifyStalled(current as never), {
      initialProps: { current: scan },
    });

  it("stalls after the identify limit online and follows the scan once it has a result", async () => {
    const hook = await watch({ status: "pending" });
    await act(() => jest.advanceTimersByTime(IDENTIFY_STALL_MS - 1));
    expect(hook.result.current).toBe(false);
    await act(() => jest.advanceTimersByTime(1));
    expect(hook.result.current).toBe(true);
    await hook.rerender({ current: { status: "identified" } });
    expect(hook.result.current).toBe(false);
    await hook.rerender({ current: { status: "pending" } });
    expect(hook.result.current).toBe(false);
  });

  it("keeps waiting offline and starts the limit over on reconnect", async () => {
    mockNetwork = { isConnected: false, isInternetReachable: false };
    const hook = await watch({ status: "pending" });
    await act(() => jest.advanceTimersByTime(IDENTIFY_STALL_MS));
    expect(hook.result.current).toBe(false);
    mockNetwork = { isConnected: true, isInternetReachable: true };
    await hook.rerender({ current: { status: "pending" } });
    await act(() => jest.advanceTimersByTime(IDENTIFY_STALL_MS));
    expect(hook.result.current).toBe(true);
    mockNetwork = { isConnected: false, isInternetReachable: false };
    await hook.rerender({ current: { status: "pending" } });
    expect(hook.result.current).toBe(false);
  });
});
