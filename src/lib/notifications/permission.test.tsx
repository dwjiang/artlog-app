import { renderHook, waitFor } from "@testing-library/react-native";
import * as Notifications from "expo-notifications";

import { changeAppState, mockAppState } from "@/lib/app-state.testing";

import { useNotificationPermission } from "./permission";

const permission = (status: number) => ({ status: "", granted: status === 2, ios: { status } }) as never;

beforeEach(() => {
  jest.clearAllMocks();
  mockAppState();
});

afterEach(() => jest.restoreAllMocks());

it("rereads the permission once per return to the app, however many hooks are mounted", async () => {
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(2));
  const first = await renderHook(useNotificationPermission);
  const second = await renderHook(useNotificationPermission);
  await waitFor(() => expect(first.result.current).toBe("granted"));
  jest.mocked(Notifications.getPermissionsAsync).mockClear().mockResolvedValue(permission(1));

  await changeAppState("active");

  await waitFor(() => expect(first.result.current).toBe("denied"));
  expect(second.result.current).toBe("denied");
  expect(Notifications.getPermissionsAsync).toHaveBeenCalledTimes(1);
});
