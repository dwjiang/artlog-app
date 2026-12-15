import { act, renderHook, waitFor } from "@testing-library/react-native";
import { eq } from "drizzle-orm";
import { AppState, type AppStateStatus } from "react-native";

import { db } from "@/db/client";
import { settings, type ArtworkEncounter, type SavedWork, type Visit } from "@/db/schema";

import { useWidgetCollection, WidgetProvider } from "./widget-provider";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
// Stable snapshots per query, as a live query returns until its tables change.
const mockReads: Record<string, { data: unknown[]; updatedAt: Date }> = {};
const read = (data: unknown[]) => ({ data, updatedAt: new Date(0) });
jest.mock("drizzle-orm/expo-sqlite", () => ({ useLiveQuery: (query: string) => mockReads[query] }));
jest.mock("@/db/repos/saved-works", () => ({ listSavedWorks: () => "works" }));
jest.mock("@/db/repos/visits", () => ({ listVisits: () => "visits" }));
jest.mock("@/db/repos/artwork-album", () => ({
  selectArtworkEncounters: () => "encounters",
  selectAllArtworkPhotos: () => "photos",
}));
jest.mock("@/lib/account/owner-store", () => ({
  getLocalOwner: () => "device:test",
  useLocalOwner: () => "device:test",
  subscribeOwnerChange: () => () => {},
}));
const mockWrite = jest.fn();
const mockPrepare = jest.fn();
jest.mock("./widget-storage", () => ({
  prepareWidgetFont: async () => {},
  prepareWidgetArtwork: async (...args: unknown[]) => mockPrepare(...args),
  writeWidgetManifest: (...args: unknown[]) => mockWrite(...args),
  pruneWidgetImages: () => {},
  clearWidgetCollection: () => {},
}));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));

const settingsError = "Your widget settings could not be saved. Try again.";
const publishError = "Your widget could not update. Try again.";
let changeState: (state: AppStateStatus) => void;

const storedSettings = () => db.select().from(settings).where(eq(settings.key, "widgets:device:test")).get()?.value;

async function renderCollection() {
  const view = await renderHook(() => useWidgetCollection(), { wrapper: WidgetProvider });
  await waitFor(() => expect(view.result.current.syncing).toBe(false));
  return view;
}

beforeEach(() => {
  jest.restoreAllMocks();
  mockWrite.mockReset();
  mockPrepare.mockReset();
  for (const query of ["works", "visits", "encounters", "photos"]) mockReads[query] = read([]);
  db.delete(settings).run();
  jest.spyOn(AppState, "addEventListener").mockImplementation((_event, listener) => {
    changeState = listener;
    return { remove: jest.fn() };
  });
});

it("keeps a failed settings save on screen through later publishes until Retry saves it", async () => {
  const view = await renderCollection();
  jest.spyOn(db, "insert").mockImplementationOnce(() => {
    throw new Error("disk I/O error");
  });
  await act(async () => view.result.current.update({ color: "sage" }));
  expect(view.result.current.error).toBe(settingsError);
  expect(view.result.current.preferences.color).toBe("paper");

  await act(async () => changeState("active"));
  await waitFor(() => expect(mockWrite).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(view.result.current.syncing).toBe(false));
  expect(view.result.current.error).toBe(settingsError);

  await act(async () => view.result.current.retry());
  expect(view.result.current.preferences.color).toBe("sage");
  expect(view.result.current.error).toBeUndefined();
  expect(JSON.parse(storedSettings()!)).toMatchObject({ color: "sage" });
});

it("republishes on Retry after a failed publish", async () => {
  mockWrite.mockImplementationOnce(() => {
    throw new Error("No space left on device");
  });
  const view = await renderCollection();
  expect(view.result.current.error).toBe(publishError);

  await act(async () => view.result.current.retry());
  await waitFor(() => expect(mockWrite).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(view.result.current.error).toBeUndefined());
});

it("applies a saved choice and republishes the widget with it", async () => {
  const view = await renderCollection();
  await act(async () => view.result.current.update({ color: "rose" }));
  expect(view.result.current.preferences.color).toBe("rose");
  expect(JSON.parse(storedSettings()!)).toMatchObject({ color: "rose" });
  await waitFor(() => expect(mockWrite).toHaveBeenCalledTimes(2));
  expect(mockWrite.mock.calls[1]).not.toEqual(mockWrite.mock.calls[0]);
});

it("shows the whole collection while the chosen visit is gone and the chosen visit again once it is relinked", async () => {
  const owner = "device:test";
  const source = { kind: "visit", id: "paris" } as const;
  db.insert(settings)
    .values({ key: "widgets:device:test", value: JSON.stringify({ source }) })
    .run();
  mockReads.works = read([
    { owner, localId: "monet", title: "Water Lilies", artist: "Claude Monet", cropPath: "monet.jpg", deletedAt: null },
  ] as SavedWork[]);
  const view = await renderCollection();
  expect(view.result.current.sourceUnavailable).toBe(true);
  expect(view.result.current.artworks).toEqual([expect.objectContaining({ id: "monet", visitId: undefined })]);
  expect(mockPrepare).toHaveBeenLastCalledWith(expect.objectContaining({ id: "monet" }), owner);
  expect(view.result.current.preferences.source).toEqual(source);
  expect(JSON.parse(storedSettings()!)).toMatchObject({ source });

  mockReads.visits = read([
    { owner, localId: "paris", venueName: "Musée de l’Orangerie", visitedOn: "2026-06-14" },
  ] as Visit[]);
  mockReads.encounters = read([
    { owner, savedLocalId: "monet", visitLocalId: "paris", deletedAt: null },
  ] as ArtworkEncounter[]);
  await view.rerender({});
  await waitFor(() => expect(view.result.current.syncing).toBe(false));
  expect(view.result.current.sourceUnavailable).toBe(false);
  expect(view.result.current.artworks).toEqual([expect.objectContaining({ id: "monet", visitId: "paris" })]);
});
