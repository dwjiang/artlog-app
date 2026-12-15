import { act, renderHook, waitFor } from "@testing-library/react-native";

import { useVisitView } from "./use-visit-view";

const mockSettings = new Map<string, string>();
let mockPending: Promise<string | undefined> | undefined;
let mockFailingSaves = 0;
jest.mock("@/db/repos/settings", () => ({
  getSetting: (key: string) => mockPending ?? Promise.resolve(mockSettings.get(key)),
  setSetting: async (key: string, value: string) => {
    if (mockFailingSaves > 0) {
      mockFailingSaves--;
      throw new Error("disk full");
    }
    mockSettings.set(key, value);
  },
}));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));
afterEach(() => {
  mockPending = undefined;
  mockFailingSaves = 0;
});

it("defaults to Globe once read and remembers the selection for its local owner", async () => {
  const first = await renderHook(() => useVisitView("a"));
  await waitFor(() => expect(first.result.current.mode).toBe("globe"));
  await act(() => first.result.current.changeMode("list"));
  await first.unmount();
  const restored = await renderHook(() => useVisitView("a"));
  await waitFor(() => expect(restored.result.current.mode).toBe("list"));
  await restored.unmount();
  const other = await renderHook(() => useVisitView("b"));
  await waitFor(() => expect(other.result.current.mode).toBe("globe"));
});

it("reports no mode until the preference is read, unless the user picks one first", async () => {
  mockPending = new Promise(() => {});
  const view = await renderHook(() => useVisitView("c"));
  expect(view.result.current.mode).toBeUndefined();
  await act(() => view.result.current.changeMode("list"));
  expect(view.result.current.mode).toBe("list");
});

it("keeps a choice that could not be saved on screen and says so until a later choice is stored", async () => {
  const view = await renderHook(() => useVisitView("d"));
  await waitFor(() => expect(view.result.current.mode).toBe("globe"));
  mockFailingSaves = 1;
  await act(() => view.result.current.changeMode("list"));
  await waitFor(() => expect(view.result.current.error).toBe("The view preference could not be saved."));
  expect(view.result.current.mode).toBe("list");
  expect(mockSettings.has("visit-view:d")).toBe(false);
  mockFailingSaves = 1;
  await act(() => {
    view.result.current.changeMode("globe");
    view.result.current.changeMode("list");
  });
  await waitFor(() => expect(mockSettings.get("visit-view:d")).toBe("list"));
  expect(view.result.current.error).toBeUndefined();
});
