import { act, renderHook, waitFor } from "@testing-library/react-native";

import * as settings from "@/db/repos/settings";
import { removeSetting, setSetting } from "@/db/repos/settings";
import { reportError } from "@/lib/observability";

import { useIntroduction, useWelcomeDue, WELCOME_SEEN_SETTING } from "./introduction";
import { initializeOwner, switchOwner } from "./owner-store";

const tabs = ["(tabs)", "(home)"];
let mockSegments = tabs;
jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("expo-router", () => ({ useSegments: () => mockSegments }));
let mockJudgesDemo = false;
jest.mock("@/lib/judges-demo", () => ({ isJudgesDemo: () => mockJudgesDemo }));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));

let installs = 0;
beforeEach(async () => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  mockSegments = tabs;
  mockJudgesDemo = false;
  await removeSetting(WELCOME_SEEN_SETTING);
  await removeSetting("local-profile-name");
  // Each test is a fresh install, which reads the welcome-seen flag again.
  initializeOwner(`install-${++installs}`);
});

it("holds a new guest through the welcome and the sign-in it hands off to, then marks it ended for that launch", async () => {
  const { result, rerender } = await renderHook(() => useIntroduction());
  await act(async () => {});
  expect(result.current).toBe("pending");

  for (const top of ["welcome", "sign-in", "create-profile"]) {
    mockSegments = [top];
    await rerender({});
    expect(result.current).toBe("pending");
  }

  mockSegments = tabs;
  await rerender({});
  expect(result.current).toBe("justEnded");
  mockSegments = ["welcome"];
  await rerender({});
  expect(result.current).toBe("justEnded");
});

it("does not end the introduction early when a sign-in during the welcome switches the owner", async () => {
  const { result, rerender } = await renderHook(() => useIntroduction());
  await act(async () => {});
  mockSegments = ["welcome"];
  await rerender({});
  await act(() => switchOwner("account:alex", "scope-a"));
  expect(result.current).toBe("pending");
  mockSegments = tabs;
  await rerender({});
  expect(result.current).toBe("justEnded");
});

it("does not hold someone who completed onboarding on an earlier launch, even without a name", async () => {
  await setSetting(WELCOME_SEEN_SETTING, "true");
  const { result } = await renderHook(() => useIntroduction());
  await waitFor(() => expect(result.current).toBe("over"));
});

it("holds the venue gate again while the welcome reopens after local data is erased", async () => {
  await setSetting(WELCOME_SEEN_SETTING, "true");
  const { result, rerender } = await renderHook(() => ({ introduction: useIntroduction(), due: useWelcomeDue() }));
  await waitFor(() => expect(result.current.introduction).toBe("over"));
  expect(result.current.due).toBe(false);

  await removeSetting(WELCOME_SEEN_SETTING);
  await act(() => initializeOwner("erased"));
  await waitFor(() => expect(result.current.due).toBe(true));
  expect(result.current.introduction).toBe("pending");
  mockSegments = ["welcome"];
  await rerender({});
  expect(result.current).toEqual({ introduction: "pending", due: false });
  mockSegments = tabs;
  await rerender({});
  expect(result.current.introduction).toBe("justEnded");
});

it("reads the flag once for both readers, so a failed read neither opens the welcome nor holds the venue gate", async () => {
  const failure = new Error("Disk unavailable");
  const read = jest.spyOn(settings, "getSetting").mockRejectedValueOnce(failure);
  const { result } = await renderHook(() => ({ introduction: useIntroduction(), due: useWelcomeDue() }));
  await waitFor(() => expect(result.current.introduction).toBe("over"));
  expect(result.current.due).toBe(false);
  expect(read).toHaveBeenCalledTimes(1);
  expect(reportError).toHaveBeenCalledTimes(1);
  expect(reportError).toHaveBeenCalledWith(failure, "account.introduction.load");
});

it("starts the judges' demo build as a launch that has just finished the welcome", async () => {
  mockJudgesDemo = true;
  const { result } = await renderHook(() => ({ introduction: useIntroduction(), due: useWelcomeDue() }));
  expect(result.current).toEqual({ introduction: "justEnded", due: false });
  await act(async () => {});
  expect(result.current).toEqual({ introduction: "justEnded", due: false });
});
