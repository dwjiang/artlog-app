import { act, renderHook, waitFor } from "@testing-library/react-native";

import { getSetting, setSetting } from "@/db/repos/settings";

import { useLeaderboardChoice } from "./use-leaderboard-choice";

jest.mock("@/db/repos/settings", () => ({
  getSetting: jest.fn(),
  setSetting: jest.fn(),
}));
beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(getSetting).mockResolvedValue(undefined);
  jest.mocked(setSetting).mockResolvedValue(undefined);
});

it("restores every filter after reopening the board", async () => {
  let saved: string | undefined;
  jest.mocked(getSetting).mockImplementation(async () => saved);
  jest.mocked(setSetting).mockImplementation(async (_key, value) => {
    saved = value;
  });
  const first = await renderHook(useLeaderboardChoice);
  await act(() => first.result.current.changeChoice({ audience: "global" }));
  await act(() => first.result.current.changeChoice({ metric: "artworks" }));
  await first.unmount();
  const reopened = await renderHook(useLeaderboardChoice);
  await waitFor(() =>
    expect(reopened.result.current.choice).toEqual({
      audience: "global",
      metric: "artworks",
    }),
  );
});

it("does not overwrite a new choice with a delayed stored value", async () => {
  let resolve!: (value: string) => void;
  jest.mocked(getSetting).mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const hook = await renderHook(useLeaderboardChoice);
  await act(() => hook.result.current.changeChoice({ audience: "global" }));
  await act(() => resolve('{"audience":"friends"}'));
  expect(hook.result.current.choice.audience).toBe("global");
});

it("uses valid defaults for malformed stored preferences", async () => {
  jest.mocked(getSetting).mockResolvedValue("{broken");
  const hook = await renderHook(useLeaderboardChoice);
  expect(hook.result.current.choice).toEqual({
    audience: "friends",
    metric: "visits",
  });
});

it("keeps browsing available when preferences cannot save", async () => {
  jest.mocked(setSetting).mockRejectedValue(new Error("disk full"));
  const hook = await renderHook(useLeaderboardChoice);
  await act(() => hook.result.current.changeChoice({ metric: "artworks" }));
  expect(hook.result.current.choice.metric).toBe("artworks");
  await waitFor(() => expect(hook.result.current.error).toMatch(/could not be remembered/));
});

it("reports the choice as loaded only once the stored one arrives", async () => {
  let resolve!: (value: string) => void;
  jest.mocked(getSetting).mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const hook = await renderHook(useLeaderboardChoice);
  expect(hook.result.current.loaded).toBe(false);
  await act(() => resolve('{"audience":"global","metric":"artworks"}'));
  expect(hook.result.current).toMatchObject({ loaded: true, choice: { audience: "global", metric: "artworks" } });
});

it("keeps a choice made before the stored one fails to load, without a load error", async () => {
  let reject!: (error: Error) => void;
  jest.mocked(getSetting).mockReturnValue(
    new Promise((_done, fail) => {
      reject = fail;
    }),
  );
  const hook = await renderHook(useLeaderboardChoice);
  await act(() => hook.result.current.changeChoice({ audience: "global" }));
  await act(() => reject(new Error("database locked")));
  expect(hook.result.current).toMatchObject({ loaded: true, choice: { audience: "global" }, error: undefined });
});

it("says the saved filters could not load when nothing was chosen yet", async () => {
  jest.mocked(getSetting).mockRejectedValue(new Error("database locked"));
  const hook = await renderHook(useLeaderboardChoice);
  await waitFor(() => expect(hook.result.current.error).toBe("Your saved filters could not load."));
  expect(hook.result.current).toMatchObject({ loaded: true, choice: { audience: "friends", metric: "visits" } });
});
