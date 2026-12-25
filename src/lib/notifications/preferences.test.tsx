import { renderHook, waitFor } from "@testing-library/react-native";

import { db } from "@/db/client";
import { settings } from "@/db/schema";
import { changeAppState, mockAppState } from "@/lib/app-state.testing";

import { useNotificationPreferences } from "./preferences";

jest.mock("@/db/client");

const failNextRead = () =>
  jest.spyOn(db, "select").mockImplementationOnce(() => {
    throw new Error("database is locked");
  });

beforeEach(async () => {
  mockAppState();
  await db.delete(settings);
});

afterEach(() => jest.restoreAllMocks());

it("retries a failed first read when the app returns to the foreground", async () => {
  failNextRead();
  const { result } = await renderHook(useNotificationPreferences);
  await waitFor(() => expect(result.current).toEqual({ failed: true }));

  await changeAppState("active");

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
