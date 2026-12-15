import { act, renderHook, waitFor } from "@testing-library/react-native";
import * as Notifications from "expo-notifications";
import { AppState, type AppStateStatus } from "react-native";

import { useNotificationPermission } from "./permission";

const appStateListeners = new Set<(state: AppStateStatus) => void>();
const permission = (status: number) => ({ status: "", granted: status === 2, ios: { status } }) as never;

beforeEach(() => {
  jest.clearAllMocks();
  appStateListeners.clear();
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    appStateListeners.add(listener);
    return { remove: () => appStateListeners.delete(listener) };
  });
});

afterEach(() => jest.restoreAllMocks());

it("rereads the permission once per return to the app, however many hooks are mounted", async () => {
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(2));
  const first = await renderHook(useNotificationPermission);
  const second = await renderHook(useNotificationPermission);
  await waitFor(() => expect(first.result.current).toBe("granted"));
  jest.mocked(Notifications.getPermissionsAsync).mockClear().mockResolvedValue(permission(1));

  await act(() => {
    for (const listener of appStateListeners) listener("active");
  });

  await waitFor(() => expect(first.result.current).toBe("denied"));
  expect(second.result.current).toBe("denied");
  expect(Notifications.getPermissionsAsync).toHaveBeenCalledTimes(1);
});
