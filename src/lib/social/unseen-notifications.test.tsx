import { renderHook } from "@testing-library/react-native";
import { setBadgeCountAsync } from "expo-notifications";

import { countBadge, useWatchUnseenNotifications } from "./unseen-notifications";
import type { SocialSession } from "./use-social-session";

const mockLoadMore = jest.fn();
let mockItems: { id: string; kind: string; postId?: string }[];
let mockCanLoadMore: boolean;
let mockLoading: boolean;
let mockError: Error | undefined;
let mockPages: number;
let mockSession: Pick<SocialSession, "status" | "key">;
const mockArgs = jest.fn();
jest.mock("./use-social-session", () => ({ useSocialSession: () => mockSession }));
jest.mock("./use-social-query", () => ({
  useCursorPages: (_query: unknown, args: unknown) => {
    mockArgs(args);
    return {
      items: mockItems,
      canLoadMore: mockCanLoadMore,
      loading: mockLoading,
      error: mockError,
      validLength: mockPages,
      loadMore: mockLoadMore,
    };
  },
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockItems = [];
  mockCanLoadMore = true;
  mockLoading = false;
  mockError = undefined;
  mockPages = 1;
  mockSession = { status: "ready", key: "account-a" };
});

it("continues through hidden pages, counts likes on one visit once, and badges the app icon", async () => {
  const view = await renderHook(() => useWatchUnseenNotifications());
  expect(mockLoadMore).toHaveBeenCalledTimes(1);
  mockItems = [{ id: "like-a", kind: "visitLike", postId: "visit-a" }];
  await view.rerender({});
  expect(view.result.current).toBe(1);
  mockItems = [
    ...mockItems,
    { id: "like-b", kind: "visitLike", postId: "visit-a" },
    { id: "request", kind: "friendRequest" },
  ];
  mockCanLoadMore = false;
  await view.rerender({});
  expect(view.result.current).toBe(2);
  expect(setBadgeCountAsync).toHaveBeenLastCalledWith(2);
});

it("stops loading once the count passes the badge cap", async () => {
  mockItems = Array.from({ length: 100 }, (_, index) => ({ id: String(index), kind: "visitComment" }));
  const view = await renderHook(() => useWatchUnseenNotifications());
  expect(view.result.current).toBe(100);
  expect(countBadge(view.result.current)).toBe("99+");
  expect(mockLoadMore).not.toHaveBeenCalled();
  expect(setBadgeCountAsync).toHaveBeenLastCalledWith(100);
});

it("stops after the newest hundred unseen rows, the rows a push counts, even when likes group them", async () => {
  mockItems = Array.from({ length: 100 }, (_, index) => ({ id: String(index), kind: "visitLike", postId: "visit-a" }));
  mockPages = 10;
  const view = await renderHook(() => useWatchUnseenNotifications());
  expect(view.result.current).toBe(1);
  expect(mockLoadMore).not.toHaveBeenCalled();
  expect(setBadgeCountAsync).toHaveBeenLastCalledWith(1);
});

it("skips the query and clears the app icon badge without a profile", async () => {
  mockSession = { status: "signed-out", key: "guest" };
  mockCanLoadMore = false;
  const view = await renderHook(() => useWatchUnseenNotifications());
  expect(mockArgs).toHaveBeenLastCalledWith("skip");
  expect(view.result.current).toBe(0);
  expect(countBadge(view.result.current)).toBeUndefined();
  expect(setBadgeCountAsync).toHaveBeenLastCalledWith(0);
});

it.each(["loading", "offline", "error"] as const)(
  "keeps the badge a push set while the session is %s",
  async (status) => {
    mockSession = { status, key: "account-a" };
    mockCanLoadMore = false;
    const view = await renderHook(() => useWatchUnseenNotifications());
    expect(mockArgs).toHaveBeenLastCalledWith("skip");
    expect(view.result.current).toBe(0);
    expect(setBadgeCountAsync).not.toHaveBeenCalled();
  },
);

it("badges the app icon only once every page up to the cap has answered", async () => {
  mockLoading = true;
  mockCanLoadMore = false;
  const view = await renderHook(() => useWatchUnseenNotifications());
  mockLoading = false;
  mockCanLoadMore = true;
  mockItems = [{ id: "comment-a", kind: "visitComment" }];
  await view.rerender({});
  expect(mockLoadMore).toHaveBeenCalled();
  expect(setBadgeCountAsync).not.toHaveBeenCalled();
  mockItems = [...mockItems, { id: "comment-b", kind: "visitComment" }];
  mockCanLoadMore = false;
  mockPages = 2;
  await view.rerender({});
  expect(setBadgeCountAsync).toHaveBeenCalledTimes(1);
  expect(setBadgeCountAsync).toHaveBeenCalledWith(2);
});

it("keeps the badge when the unseen read fails", async () => {
  mockCanLoadMore = false;
  mockError = new Error("Network request failed");
  await renderHook(() => useWatchUnseenNotifications());
  expect(setBadgeCountAsync).not.toHaveBeenCalled();
});
