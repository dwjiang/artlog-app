import { act, renderHook, waitFor } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";

import { db } from "@/db/client";
import { settings } from "@/db/schema";

import { setNotificationPreference, useNotificationPreferences } from "./preferences";

jest.mock("@/db/client", () => ({ db: jest.requireActual("@/db/test-db").createTestDatabase() }));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));

const appStateListeners = new Set<(state: AppStateStatus) => void>();
const failNextRead = () =>
  jest.spyOn(db, "select").mockImplementationOnce(() => {
    throw new Error("database is locked");
  });

beforeEach(async () => {
  appStateListeners.clear();
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    appStateListeners.add(listener);
    return { remove: () => appStateListeners.delete(listener) };
  });
  await db.delete(settings);
});

afterEach(() => jest.restoreAllMocks());

it("retries a failed first read when the app returns to the foreground", async () => {
  failNextRead();
  const { result } = await renderHook(useNotificationPreferences);
  await waitFor(() => expect(result.current).toEqual({ failed: true }));

  await act(() => {
    for (const listener of appStateListeners) listener("active");
  });

  await waitFor(() => expect(result.current.failed).toBe(false));
  expect(result.current.preferences?.visitReminders).toBe(true);
});

it("gives every mounted hook the latest read, so a later mount recovers an earlier failure", async () => {
  failNextRead();
  const first = await renderHook(useNotificationPreferences);
  await waitFor(() => expect(first.result.current.failed).toBe(true));

  await renderHook(useNotificationPreferences);

  await waitFor(() => expect(first.result.current.failed).toBe(false));
  expect(first.result.current.preferences?.exhibitionReminders).toBe(true);
});

it("shows a switch change to every mounted hook", async () => {
  const first = await renderHook(useNotificationPreferences);
  const second = await renderHook(useNotificationPreferences);
  await waitFor(() => expect(first.result.current.preferences?.visitReminders).toBe(true));

  await act(() => setNotificationPreference("visitReminders", false));

  await waitFor(() => expect(first.result.current.preferences?.visitReminders).toBe(false));
  expect(second.result.current.preferences?.visitReminders).toBe(false);
});
