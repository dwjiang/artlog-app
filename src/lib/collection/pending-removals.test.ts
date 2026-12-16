import { act, renderHook } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";

import { softDeleteSavedWork } from "@/db/repos/saved-works";
import { addBreadcrumb, reportError } from "@/lib/observability";

import { commitRemoval, scheduleRemoval, undoRemoval, usePendingRemovals, useRemovedWorkIds } from "./pending-removals";

jest.mock("@/lib/observability", () => ({
  addBreadcrumb: jest.fn(),
  reportError: jest.fn(),
}));
jest.mock("@/db/repos/saved-works", () => ({
  softDeleteSavedWork: jest.fn().mockResolvedValue(undefined),
}));
const presetState = AppState.currentState;
let appStateListener: ((state: AppStateStatus) => void) | undefined;
beforeEach(() => {
  jest.useFakeTimers();
  AppState.currentState = "active";
  jest.clearAllMocks();
  jest.spyOn(AppState, "addEventListener").mockImplementation((_event, listener) => {
    appStateListener = listener;
    return { remove: jest.fn() };
  });
});
afterEach(() => {
  AppState.currentState = presetState;
  jest.useRealTimers();
});

it("undo cancels deletion even after the detail screen has closed", async () => {
  const item = { owner: "account:a", localId: "undo", title: "Water Lilies" };
  const view = await renderHook(usePendingRemovals);
  const hidden = await renderHook(() => useRemovedWorkIds(item.owner));
  await act(() => scheduleRemoval(item));
  await act(() => scheduleRemoval(item));
  expect(view.result.current).toEqual([{ ...item, status: "undoable" }]);
  expect(hidden.result.current).toContain(item.localId);
  await act(() => jest.advanceTimersByTime(5000));
  await act(() => undoRemoval(item));
  await act(() => undoRemoval(item));
  await act(() => jest.advanceTimersByTime(6000));
  expect(softDeleteSavedWork).not.toHaveBeenCalled();
  expect(reportError).not.toHaveBeenCalled();
  expect(view.result.current).toEqual([]);
  expect(hidden.result.current).not.toContain(item.localId);
  expect(jest.mocked(addBreadcrumb).mock.calls).toEqual([
    ["collection.remove.scheduled"],
    ["collection.remove.undone"],
  ]);
});

it("commits to the original owner and exposes a failed removal for retry", async () => {
  const item = { owner: "account:original", localId: "retry", title: "Irises" };
  jest.mocked(softDeleteSavedWork).mockRejectedValueOnce(new Error("Disk full"));
  const view = await renderHook(usePendingRemovals);
  const hidden = await renderHook(() => useRemovedWorkIds(item.owner));
  await act(() => scheduleRemoval(item));
  expect(hidden.result.current).toContain(item.localId);
  await act(() => jest.advanceTimersByTime(6000));
  expect(softDeleteSavedWork).toHaveBeenCalledWith("retry", expect.any(Number), "account:original");
  expect(view.result.current[0].status).toBe("failed");
  expect(reportError).toHaveBeenCalledWith(expect.objectContaining({ message: "Disk full" }), "collection.remove", {
    data: { trigger: "timer", appState: "active" },
  });
  expect(hidden.result.current).not.toContain(item.localId);
  expect(jest.mocked(addBreadcrumb).mock.calls).toEqual([
    ["collection.remove.scheduled"],
    ["collection.remove.commit", { retry: false }],
  ]);
  expect(jest.mocked(addBreadcrumb).mock.invocationCallOrder[1]).toBeLessThan(
    jest.mocked(reportError).mock.invocationCallOrder[0],
  );
  await act(() => commitRemoval(view.result.current[0]));
  expect(view.result.current).toEqual([]);
  expect(hidden.result.current).toContain(item.localId);
  expect(jest.mocked(addBreadcrumb).mock.calls).toEqual([
    ["collection.remove.scheduled"],
    ["collection.remove.commit", { retry: false }],
    ["collection.remove.commit", { retry: true }],
    ["collection.remove.committed"],
  ]);
});

it("hides committed removals from late subscribers without hiding another owner’s artwork", async () => {
  const item = {
    owner: "account:deleted-owner",
    localId: "shared-id",
    title: "Water Lilies",
  };
  await act(() => scheduleRemoval(item));
  await act(() => jest.advanceTimersByTime(6000));
  const view = await renderHook((owner: string) => useRemovedWorkIds(owner), {
    initialProps: item.owner,
  });
  expect(view.result.current).toContain(item.localId);
  await view.rerender("account:other-owner");
  expect(view.result.current).not.toContain(item.localId);
});

it("commits undoable removals when the app leaves the foreground instead of waiting for the timer", async () => {
  const item = {
    owner: "account:a",
    localId: "background",
    title: "Haystacks",
  };
  const view = await renderHook(usePendingRemovals);
  await act(() => scheduleRemoval(item));
  await act(() => appStateListener?.("background"));
  expect(softDeleteSavedWork).toHaveBeenCalledWith("background", expect.any(Number), "account:a");
  expect(view.result.current).toEqual([]);
  await act(() => jest.advanceTimersByTime(6000));
  expect(softDeleteSavedWork).toHaveBeenCalledTimes(1);
  expect(jest.mocked(addBreadcrumb).mock.calls).toEqual([
    ["collection.remove.scheduled"],
    ["collection.remove.commit", { retry: false }],
    ["collection.remove.committed"],
  ]);
});

it("distinguishes a lifecycle flush from a user retry without reporting removal details", async () => {
  const item = { owner: "account:private", localId: "private-id", title: "Private title" };
  const failure = new Error("Unable to open database file");
  jest.mocked(softDeleteSavedWork).mockRejectedValueOnce(failure).mockRejectedValueOnce(failure);
  const view = await renderHook(usePendingRemovals);

  await act(() => scheduleRemoval(item));
  await act(() => {
    AppState.currentState = "inactive";
    appStateListener?.("inactive");
  });
  expect(view.result.current[0].status).toBe("failed");

  AppState.currentState = "active";
  await act(() => commitRemoval(view.result.current[0]));
  expect(view.result.current[0].status).toBe("failed");
  expect(jest.mocked(reportError).mock.calls).toEqual([
    [failure, "collection.remove", { data: { trigger: "leaving-foreground", appState: "inactive" } }],
    [failure, "collection.remove", { data: { trigger: "manual", appState: "active" } }],
  ]);
  await act(() => undoRemoval(item));
});

it("removing an artwork again after its removal failed starts a new undo window", async () => {
  const item = { owner: "account:a", localId: "remove-again", title: "Irises" };
  jest.mocked(softDeleteSavedWork).mockRejectedValueOnce(new Error("Disk full"));
  const view = await renderHook(usePendingRemovals);
  const hidden = await renderHook(() => useRemovedWorkIds(item.owner));
  await act(() => scheduleRemoval(item));
  await act(() => jest.advanceTimersByTime(6000));
  expect(view.result.current).toEqual([{ ...item, status: "failed" }]);
  expect(hidden.result.current).not.toContain(item.localId);

  await act(() => scheduleRemoval(item));
  expect(view.result.current).toEqual([{ ...item, status: "undoable" }]);
  expect(hidden.result.current).toContain(item.localId);
  await act(() => jest.advanceTimersByTime(6000));
  expect(softDeleteSavedWork).toHaveBeenCalledTimes(2);
  expect(view.result.current).toEqual([]);
  expect(hidden.result.current).toContain(item.localId);

  await act(() => scheduleRemoval(item));
  await act(() => jest.advanceTimersByTime(6000));
  expect(view.result.current).toEqual([]);
  expect(softDeleteSavedWork).toHaveBeenCalledTimes(2);
});

it("deletes once for repeated Retry taps and never after Undo", async () => {
  const item = { owner: "account:a", localId: "stale-toast", title: "Haystacks" };
  jest.mocked(softDeleteSavedWork).mockRejectedValueOnce(new Error("Disk full"));
  const view = await renderHook(usePendingRemovals);
  const hidden = await renderHook(() => useRemovedWorkIds(item.owner));
  await act(() => scheduleRemoval(item));
  await act(() => jest.advanceTimersByTime(6000));
  const failed = view.result.current[0];

  await act(() => Promise.all([commitRemoval(failed), commitRemoval(failed)]));
  expect(softDeleteSavedWork).toHaveBeenCalledTimes(2);
  expect(view.result.current).toEqual([]);

  const other = { owner: "account:a", localId: "undone-before-retry", title: "Poplars" };
  jest.mocked(softDeleteSavedWork).mockRejectedValueOnce(new Error("Disk full"));
  await act(() => scheduleRemoval(other));
  await act(() => jest.advanceTimersByTime(6000));
  const stale = view.result.current[0];
  await act(() => {
    undoRemoval(stale);
    return commitRemoval(stale);
  });
  expect(softDeleteSavedWork).toHaveBeenCalledTimes(3);
  expect(view.result.current).toEqual([]);
  expect(hidden.result.current).not.toContain(other.localId);
});
