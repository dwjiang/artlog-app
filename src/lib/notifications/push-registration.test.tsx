import { act, render, waitFor } from "@testing-library/react-native";
import type { NetworkState } from "expo-network";
import * as Notifications from "expo-notifications";
import { AppState, type AppStateStatus } from "react-native";

import { db } from "@/db/client";
import { settings } from "@/db/schema";

import { setNotificationPreference } from "./preferences";
import { PushRegistration } from "./push-registration";

const mockRegister = jest.fn(async (_: unknown) => null);
const mockReportError = jest.fn();
let mockReady = true;
const online = { isConnected: true, isInternetReachable: true };
let mockNetwork: Partial<NetworkState> = online;
const mockNetworkListeners = new Set<(state: Partial<NetworkState>) => void>();
jest.mock("@/db/client", () => ({ db: jest.requireActual("@/db/test-db").createTestDatabase() }));
jest.mock("@/lib/use-device-ready", () => ({ useDeviceReady: () => mockReady }));
jest.mock("convex/react", () => ({ useMutation: () => mockRegister }));
jest.mock("@/lib/observability", () => ({ reportError: (...args: unknown[]) => mockReportError(...args) }));
jest.mock("expo-network", () => ({
  getNetworkStateAsync: async () => mockNetwork,
  addNetworkStateListener: (listener: (state: Partial<NetworkState>) => void) => {
    mockNetworkListeners.add(listener);
    return { remove: () => mockNetworkListeners.delete(listener) };
  },
}));

const permission = (status: number) => ({ status: "", granted: status === 2, ios: { status } }) as never;
const appStateListeners = new Set<(state: AppStateStatus) => void>();
const changeAppState = (state: AppStateStatus) => act(() => appStateListeners.forEach((listener) => listener(state)));
const changeNetwork = (state: Partial<NetworkState>) =>
  act(() => {
    mockNetwork = state;
    mockNetworkListeners.forEach((listener) => listener(state));
  });

beforeEach(async () => {
  jest.clearAllMocks();
  mockReady = true;
  mockNetwork = online;
  mockNetworkListeners.clear();
  appStateListeners.clear();
  jest.spyOn(AppState, "addEventListener").mockImplementation((_event, listener) => {
    appStateListeners.add(listener);
    return { remove: () => appStateListeners.delete(listener) };
  });
  await db.delete(settings);
});

it("registers this iPhone's push token with the pushes it wants, again after a change", async () => {
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(2));
  await render(<PushRegistration />);
  await waitFor(() =>
    expect(mockRegister).toHaveBeenCalledWith({
      token: "ExponentPushToken[test]",
      friends: true,
      reactions: true,
      companions: true,
      mentions: true,
    }),
  );

  await act(async () => {
    await setNotificationPreference("reactions", false);
    await setNotificationPreference("companions", false);
    await setNotificationPreference("mentions", false);
  });

  await waitFor(() =>
    expect(mockRegister).toHaveBeenLastCalledWith({
      token: "ExponentPushToken[test]",
      friends: true,
      reactions: false,
      companions: false,
      mentions: false,
    }),
  );
});

it("asks for no token until notifications are allowed and the device is registered", async () => {
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(1));
  const view = await render(<PushRegistration />);
  await waitFor(() => expect(Notifications.getPermissionsAsync).toHaveBeenCalled());

  mockReady = false;
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(2));
  await view.rerender(<PushRegistration />);

  expect(Notifications.getExpoPushTokenAsync).not.toHaveBeenCalled();
  expect(mockRegister).not.toHaveBeenCalled();
});

it("reports which step of registration failed", async () => {
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(2));
  const failure = new Error("Server Error");
  mockRegister.mockRejectedValueOnce(failure);
  await render(<PushRegistration />);
  await waitFor(() =>
    expect(mockReportError).toHaveBeenCalledWith(failure, "notifications.push.register", {
      level: "warning",
      data: { stage: "register", is_device: expect.any(Boolean), attempt: 0 },
    }),
  );
});

it("retries a registration that failed offline as soon as the connection returns", async () => {
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(2));
  mockNetwork = { isConnected: false, isInternetReachable: false };
  jest
    .mocked(Notifications.getExpoPushTokenAsync)
    .mockRejectedValueOnce(new Error("The Internet connection appears to be offline."));
  await render(<PushRegistration />);
  await waitFor(() => expect(Notifications.getExpoPushTokenAsync).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(mockNetworkListeners.size).toBeGreaterThan(0));

  await changeNetwork(online);

  await waitFor(() =>
    expect(mockRegister).toHaveBeenCalledWith(expect.objectContaining({ token: "ExponentPushToken[test]" })),
  );
  expect(mockReportError).not.toHaveBeenCalled();
});

it("waits for the foreground after a rejection and keeps that retry running through later foregrounds", async () => {
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(2));
  let finishRetry = () => {};
  mockRegister
    .mockRejectedValueOnce(new Error("Server Error"))
    .mockImplementationOnce(() => new Promise((resolve) => (finishRetry = () => resolve(null))));
  await render(<PushRegistration />);
  await waitFor(() => expect(mockReportError).toHaveBeenCalledTimes(1));

  await changeNetwork(online);
  expect(mockRegister).toHaveBeenCalledTimes(1);

  await changeAppState("active");
  await waitFor(() => expect(mockRegister).toHaveBeenCalledTimes(2));
  await changeAppState("background");
  await changeAppState("active");
  await act(() => finishRetry());

  expect(Notifications.getExpoPushTokenAsync).toHaveBeenCalledTimes(2);
  expect(mockRegister).toHaveBeenCalledTimes(2);
});
