import { act, renderHook } from "@testing-library/react-native";

import { reportError } from "@/lib/observability";
import { playToggleHaptic } from "@/lib/ui/haptics";
import { dismissToast, useToast } from "@/lib/ui/toast";

import { usePendingLikes } from "./use-pending-likes";

jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));
jest.mock("@/lib/ui/haptics");

beforeEach(() => jest.clearAllMocks());
afterEach(() => dismissToast());

const deferred = () => {
  const call: { resolve?: () => void } = {};
  const promise = new Promise<void>((resolve) => {
    call.resolve = resolve;
  });
  return { call, promise };
};

it("shows each item's requested like until its write settles and sends one write per item at a time", async () => {
  const first = deferred();
  const write = jest.fn().mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
  const { result } = await renderHook(() => usePendingLikes(write));
  await act(() => {
    result.current.setLiked("a", true);
    result.current.setLiked("a", false);
    result.current.setLiked("b", false);
  });
  expect(write.mock.calls).toEqual([
    ["a", true],
    ["b", false],
  ]);
  expect(result.current.target("a")).toBe(true);
  expect(playToggleHaptic).toHaveBeenCalledTimes(2);
  await act(() => first.call.resolve!());
  expect(result.current.target("a")).toBeUndefined();
  expect(result.current.target("b")).toBeUndefined();
});

it("reports a failed write and retries it with the same target", async () => {
  const toast = await renderHook(useToast);
  const failure = new Error("Server Error");
  const write = jest.fn().mockRejectedValueOnce(failure).mockResolvedValue(undefined);
  const { result } = await renderHook(() => usePendingLikes(write));
  await act(() => result.current.setLiked("a", false));
  expect(result.current.target("a")).toBeUndefined();
  expect(toast.result.current).toMatchObject({ message: "Couldn’t update your like.", action: { label: "Retry" } });
  expect(reportError).toHaveBeenCalledWith(failure, "social.like");
  await act(() => toast.result.current?.action?.onPress());
  expect(write.mock.calls).toEqual([
    ["a", false],
    ["a", false],
  ]);
});
