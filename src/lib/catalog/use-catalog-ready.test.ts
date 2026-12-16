import { renderHook } from "@testing-library/react-native";

import { useCatalogReady } from "./use-catalog-ready";

const mockRetry = jest.fn();
let mockConnected = true;
let mockDevice: { status: "pending" | "ready" | "failed"; error?: Error };
jest.mock("expo-network", () => ({
  useNetworkState: () => ({ isConnected: mockConnected, isInternetReachable: mockConnected }),
}));
jest.mock("@/lib/use-device-ready", () => ({ useDeviceStatus: () => ({ ...mockDevice, retry: mockRetry }) }));

beforeEach(() => {
  mockConnected = true;
  mockDevice = { status: "ready" };
});

it("keeps catalog reads and their scope through a dropped connection", async () => {
  const { result, rerender } = await renderHook(() => useCatalogReady());
  const { scope } = result.current;
  expect(result.current).toMatchObject({ ready: true, offline: false });
  mockConnected = false;
  await rerender({});
  expect(result.current).toMatchObject({ ready: true, offline: true, scope });
});

it("passes on a failed device check and its retry", async () => {
  const error = new Error("device_banned");
  mockDevice = { status: "failed", error };
  const { result } = await renderHook(() => useCatalogReady());
  expect(result.current).toMatchObject({ ready: false, error });
  result.current.retry();
  expect(mockRetry).toHaveBeenCalledTimes(1);
});
