import { act, renderHook } from "@testing-library/react-native";

import { deleteAllLocalData } from "@/db/repos/local-data";
import * as settings from "@/db/repos/settings";
import { anonymousOwner, initializeOwner, switchOwner } from "@/lib/account/owner-store";

import { useRecentSearches } from "./recent-searches";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));

beforeEach(() => {
  deleteAllLocalData();
  initializeOwner("original-installation");
});

afterEach(() => jest.restoreAllMocks());

it("forgets mounted history on erasure and never saves the erased entries again", async () => {
  const { result } = await renderHook(useRecentSearches);
  await act(() => result.current.remember({ kind: "tag", tag: "monet" }));
  const oldRemember = result.current.remember;
  await act(() => {
    deleteAllLocalData();
    initializeOwner("new-installation");
  });
  expect(result.current.recent).toEqual([]);
  await act(() => oldRemember({ kind: "tag", tag: "renoir" }));
  expect(await settings.getSetting("search.recent")).toBeUndefined();
  await act(() => result.current.remember({ kind: "tag", tag: "cassatt" }));
  expect(JSON.parse((await settings.getSetting("search.recent"))!)).toEqual([{ kind: "tag", tag: "cassatt" }]);
});

it("ignores a history read that finishes after the installation was erased", async () => {
  let finishRead!: (stored: string) => void;
  jest.spyOn(settings, "getSetting").mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        finishRead = resolve;
      }),
  );
  const { result } = await renderHook(useRecentSearches);
  await act(() => {
    deleteAllLocalData();
    initializeOwner("new-installation");
  });
  await act(() => finishRead(JSON.stringify([{ kind: "tag", tag: "monet" }])));
  expect(result.current.recent).toEqual([]);
});

it("keeps this installation's history when signing in and out", async () => {
  const { result } = await renderHook(useRecentSearches);
  await act(() => result.current.remember({ kind: "tag", tag: "monet" }));
  await act(() => switchOwner("account:person"));
  expect(result.current.recent).toEqual([{ kind: "tag", tag: "monet" }]);
  await act(() => switchOwner(anonymousOwner()));
  expect(result.current.recent).toEqual([{ kind: "tag", tag: "monet" }]);
});

it("forgets one search and keeps the rest in order", async () => {
  const { result } = await renderHook(useRecentSearches);
  for (const tag of ["monet", "renoir", "cassatt"]) {
    await act(() => result.current.remember({ kind: "tag", tag }));
  }
  await act(() => result.current.forget({ kind: "tag", tag: "renoir" }));
  const remaining = [
    { kind: "tag", tag: "cassatt" },
    { kind: "tag", tag: "monet" },
  ];
  expect(result.current.recent).toEqual(remaining);
  expect(JSON.parse((await settings.getSetting("search.recent"))!)).toEqual(remaining);
});

const deferRead = () => {
  const read: { finish?: (stored: string) => void } = {};
  jest.spyOn(settings, "getSetting").mockImplementation(
    () =>
      new Promise<string>((resolve) => {
        read.finish = resolve;
      }),
  );
  return read;
};

it("adds a search opened before the history has loaded to the stored history", async () => {
  await settings.setSetting("search.recent", JSON.stringify([{ kind: "tag", tag: "monet" }]));
  const read = deferRead();
  const save = jest.spyOn(settings, "setSetting");
  const { result } = await renderHook(useRecentSearches);
  await act(() => result.current.remember({ kind: "tag", tag: "renoir" }));
  expect(save).not.toHaveBeenCalled();
  await act(() => read.finish!(JSON.stringify([{ kind: "tag", tag: "monet" }])));
  const merged = [
    { kind: "tag", tag: "renoir" },
    { kind: "tag", tag: "monet" },
  ];
  expect(result.current.recent).toEqual(merged);
  jest.restoreAllMocks();
  expect(JSON.parse((await settings.getSetting("search.recent"))!)).toEqual(merged);
});

it("keeps a search saved on one screen when another screen mounts mid-save", async () => {
  const search = await renderHook(useRecentSearches);
  await act(() => search.result.current.remember({ kind: "tag", tag: "monet" }));
  const read = deferRead();
  const seeAll = await renderHook(useRecentSearches);
  await act(() => search.result.current.remember({ kind: "tag", tag: "renoir" }));
  // A read that started before the save answers with the older list.
  await act(() => read.finish?.(JSON.stringify([{ kind: "tag", tag: "monet" }])));
  jest.restoreAllMocks();
  await act(() => seeAll.result.current.remember({ kind: "tag", tag: "cassatt" }));
  const expected = [
    { kind: "tag", tag: "cassatt" },
    { kind: "tag", tag: "renoir" },
    { kind: "tag", tag: "monet" },
  ];
  expect(search.result.current.recent).toEqual(expected);
  expect(JSON.parse((await settings.getSetting("search.recent"))!)).toEqual(expected);
});

it("shows a search opened on one screen in every other screen's history", async () => {
  const search = await renderHook(useRecentSearches);
  const seeAll = await renderHook(useRecentSearches);
  const artwork = { kind: "artwork", artwork: { artworkId: "a1", title: "Water Lilies" } } as const;
  await act(() => seeAll.result.current.remember(artwork));
  expect(search.result.current.recent).toEqual([artwork]);
  // A later search from the first screen keeps the artwork instead of writing over it.
  await act(() => search.result.current.remember({ kind: "artist", artist: { artistId: "r1", name: "Claude Monet" } }));
  expect(JSON.parse((await settings.getSetting("search.recent"))!)).toEqual([
    { kind: "artist", artist: { artistId: "r1", name: "Claude Monet" } },
    artwork,
  ]);
});
