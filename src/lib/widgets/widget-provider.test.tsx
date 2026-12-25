import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import { useEffect } from "react";
import { AppState, Button, Text, type AppStateStatus } from "react-native";

import { db } from "@/db/client";
import { linkArtworkVisit } from "@/db/repos/artwork-album";
import { deleteAllLocalData } from "@/db/repos/local-data";
import * as savedWorks from "@/db/repos/saved-works";
import { getSetting, setSetting } from "@/db/repos/settings";
import { savedWorks as artworks, visits } from "@/db/schema";
import { anonymousOwner, initializeOwner, invalidateOwnerIdentity, switchOwner } from "@/lib/account/owner-store";
import { reportError } from "@/lib/observability";
import { setMeasurementUnits } from "@/lib/settings/measurement-units";
import { useMeasurementUnits } from "@/lib/settings/use-measurement-units";

import { useWidgetCollection, WidgetProvider } from "./widget-provider";
import type { PublishedWidget } from "./widget-publisher";
import { widgetSettingsKey } from "./widget-settings";
import { clearWidgetCollection, prepareWidgetFont, prepareWidgetPhoto, writePublishedWidget } from "./widget-storage";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
const mockChangeListeners = new Set<(event: { tableName: string }) => void>();
jest.mock("expo-sqlite", () => ({
  addDatabaseChangeListener: (listener: (event: { tableName: string }) => void) => {
    mockChangeListeners.add(listener);
    return { remove: () => mockChangeListeners.delete(listener) };
  },
}));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));
jest.mock("expo-localization", () => ({ getLocales: () => [{ measurementSystem: "metric" }] }));
let mockPublished: PublishedWidget | undefined;
jest.mock("./widget-storage", () => ({
  clearWidgetCollection: jest.fn(() => {
    mockPublished = undefined;
  }),
  prepareWidgetFont: jest.fn(async () => {}),
  prepareWidgetPhoto: jest.fn(async () => undefined),
  pruneWidgetPhotos: jest.fn(),
  readPublishedWidget: () => mockPublished,
  readWidgetEntries: () => [],
  reloadWidget: jest.fn(),
  removeWidgetPhotos: jest.fn(),
  writePublishedWidget: jest.fn((widget: PublishedWidget) => {
    mockPublished = widget;
  }),
}));

const settingsError = "Your widget settings could not be saved. Try again.";
const publishError = "Your widget could not update. Try again.";
let changeState: (state: AppStateStatus) => void;

const storedSettings = () => getSetting(widgetSettingsKey(anonymousOwner()));

async function renderCollection() {
  const view = await renderHook(() => useWidgetCollection(), { wrapper: WidgetProvider });
  await waitFor(() => expect(view.result.current.loading || view.result.current.syncing).toBe(false));
  return view;
}

const screenMounts = jest.fn();
function OpenScreen() {
  const { owner, preferences, error, retry } = useWidgetCollection();
  const { units } = useMeasurementUnits();
  useEffect(() => {
    screenMounts();
  }, []);
  return (
    <>
      <Text>{`Widget owner: ${owner}`}</Text>
      <Text>{preferences.color}</Text>
      <Text>{units}</Text>
      {error && <Button title="Retry" onPress={retry} />}
    </>
  );
}

function openScreen() {
  return render(
    <WidgetProvider>
      <OpenScreen />
    </WidgetProvider>,
  );
}

function failNextRead() {
  const query = savedWorks.listSavedWorks();
  jest.spyOn(query, "prepare").mockImplementationOnce(() => {
    throw new Error("Local read failed");
  });
  jest.spyOn(savedWorks, "listSavedWorks").mockReturnValueOnce(query);
}

beforeEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  mockPublished = undefined;
  deleteAllLocalData();
  initializeOwner("test-installation");
  jest.spyOn(AppState, "addEventListener").mockImplementation((_event, listener) => {
    changeState = listener;
    return { remove: jest.fn() };
  });
});

it("keeps screens mounted and publishes only after the new owner's queries load", async () => {
  await setSetting(widgetSettingsKey("account:alex"), JSON.stringify({ color: "sage" }));
  await openScreen();
  expect(screen.getByText(`Widget owner: ${anonymousOwner()}`)).toBeOnTheScreen();
  expect(screen.getByText("paper")).toBeOnTheScreen();
  jest.mocked(writePublishedWidget).mockClear();

  await act(() => switchOwner("account:alex"));

  expect(screen.getByText("Widget owner: account:alex")).toBeOnTheScreen();
  expect(screen.getByText("sage")).toBeOnTheScreen();
  expect(screenMounts).toHaveBeenCalledTimes(1);
  expect(clearWidgetCollection).toHaveBeenCalledTimes(1);
  expect(writePublishedWidget).toHaveBeenCalledTimes(1);
});

it("publishes for the new owner after a guest query failed", async () => {
  failNextRead();
  await openScreen();
  expect(screen.getByText("Retry")).toBeOnTheScreen();
  expect(writePublishedWidget).not.toHaveBeenCalled();

  await act(() => switchOwner("account:alex"));

  expect(screen.queryByText("Retry")).toBeNull();
  expect(writePublishedWidget).toHaveBeenCalledTimes(1);
  expect(screenMounts).toHaveBeenCalledTimes(1);
});

it("retries a failed read without closing the screen", async () => {
  failNextRead();
  await openScreen();

  await fireEvent.press(screen.getByText("Retry"));

  expect(screen.queryByText("Retry")).toBeNull();
  expect(writePublishedWidget).toHaveBeenCalledTimes(1);
  expect(screenMounts).toHaveBeenCalledTimes(1);
});

it("reloads installation preferences when local data is erased", async () => {
  await setMeasurementUnits("imperial");
  await openScreen();
  expect(screen.getByText("imperial")).toBeOnTheScreen();

  await act(() => {
    deleteAllLocalData();
    initializeOwner("fresh-installation");
  });

  expect(screen.getByText("metric")).toBeOnTheScreen();
});

it("keeps a failed settings save on screen through later publishes until Retry saves it", async () => {
  const view = await renderCollection();
  const failure = new Error("disk I/O error");
  jest.spyOn(db, "insert").mockImplementationOnce(() => {
    throw failure;
  });
  await act(async () => view.result.current.update({ color: "sage" }));
  expect(view.result.current.error).toBe(settingsError);
  expect(reportError).toHaveBeenCalledWith(failure, "settings.widget.save");
  expect(view.result.current.preferences.color).toBe("paper");

  await act(async () => changeState("active"));
  await waitFor(() => expect(view.result.current.syncing).toBe(false));
  expect(view.result.current.error).toBe(settingsError);

  await act(async () => view.result.current.retry());
  expect(view.result.current.preferences.color).toBe("sage");
  expect(view.result.current.error).toBeUndefined();
  expect(JSON.parse((await storedSettings())!)).toMatchObject({ color: "sage" });
});

it("republishes on Retry after a failed publish", async () => {
  jest.mocked(writePublishedWidget).mockImplementationOnce(() => {
    throw new Error("No space left on device");
  });
  const view = await renderCollection();
  expect(view.result.current.error).toBe(publishError);

  await act(async () => view.result.current.retry());
  await waitFor(() => expect(jest.mocked(writePublishedWidget)).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(view.result.current.error).toBeUndefined());
});

it("shows the paintings it could copy and offers Retry for one it could not", async () => {
  const failure = new Error("No space left on device");
  jest
    .mocked(prepareWidgetPhoto)
    .mockImplementation(async (path) => ({ uri: path, aspect: 1 }))
    .mockRejectedValueOnce(failure);
  await db.insert(artworks).values(
    ["monet", "manet"].map((localId, index) => ({
      owner: anonymousOwner(),
      localId,
      title: localId,
      artist: "Artist",
      cropPath: `${localId}.jpg`,
      savedAt: index,
    })),
  );
  const view = await renderCollection();
  expect(view.result.current.prepared).toHaveLength(1);
  expect(view.result.current.error).toBe(publishError);
  expect(reportError).toHaveBeenCalledTimes(1);
  expect(reportError).toHaveBeenCalledWith(failure, "widget.publish", {
    level: "warning",
    data: { stage: "photos", source: "collection", artwork_count: 2 },
  });

  await act(async () => view.result.current.retry());
  await waitFor(() => expect(view.result.current.prepared).toHaveLength(2));
  expect(view.result.current.error).toBeUndefined();
});

it("applies a saved choice and republishes the widget with it", async () => {
  const view = await renderCollection();
  await act(async () => view.result.current.update({ color: "rose" }));
  expect(view.result.current.preferences.color).toBe("rose");
  expect(JSON.parse((await storedSettings())!)).toMatchObject({ color: "rose" });
  await waitFor(() => expect(jest.mocked(writePublishedWidget)).toHaveBeenCalledTimes(2));
  expect(jest.mocked(writePublishedWidget).mock.calls[1]).not.toEqual(jest.mocked(writePublishedWidget).mock.calls[0]);
});

it("republishes for a visible change or after the widget was cleared, not for sync bookkeeping, a return or a sign-in attempt", async () => {
  jest.mocked(prepareWidgetPhoto).mockImplementation(async () => ({ uri: "file:///monet.jpg", aspect: 1 }));
  const owner = anonymousOwner();
  await db
    .insert(artworks)
    .values({ owner, localId: "monet", title: "Lilies", artist: "Claude Monet", cropPath: "monet.jpg", savedAt: 1 });
  const change = (fields: Partial<typeof artworks.$inferInsert>) =>
    act(async () => {
      await db.update(artworks).set(fields);
      for (const listener of mockChangeListeners) listener({ tableName: "savedWorks" });
    });
  const view = await renderCollection();
  expect(view.result.current.artworks).toBe(view.result.current.allArtworks);
  expect(writePublishedWidget).toHaveBeenCalledTimes(1);

  await act(async () => changeState("active"));
  await change({ syncedAt: 5, revision: 1 });
  expect(view.result.current.works).toEqual([expect.objectContaining({ syncedAt: 5 })]);
  expect(view.result.current.syncing).toBe(false);
  expect(prepareWidgetPhoto).toHaveBeenCalledTimes(1);
  expect(writePublishedWidget).toHaveBeenCalledTimes(1);

  await change({ title: "Water Lilies" });
  expect(writePublishedWidget).toHaveBeenCalledTimes(2);

  // A sign-in attempt that keeps the owner, with nothing running and with an update running.
  await act(() => invalidateOwnerIdentity());
  let finish!: () => void;
  jest.mocked(prepareWidgetPhoto).mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return { uri: "file:///edited.jpg", aspect: 1 };
  });
  await change({ cropPath: "edited.jpg" });
  await act(() => invalidateOwnerIdentity());
  await act(async () => finish());
  expect(clearWidgetCollection).not.toHaveBeenCalled();
  expect(writePublishedWidget).toHaveBeenCalledTimes(3);
  expect(view.result.current.prepared).toEqual([expect.objectContaining({ uri: "file:///edited.jpg" })]);

  // Another account that leaves before its own widget is ready.
  jest.mocked(prepareWidgetFont).mockReturnValue(new Promise(() => {}));
  await act(() => switchOwner("account:alex"));
  jest.mocked(prepareWidgetFont).mockResolvedValue(undefined);
  await act(() => switchOwner(owner));
  expect(clearWidgetCollection).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(writePublishedWidget).toHaveBeenCalledTimes(4));
});

it("does work in step with the size of the collection", async () => {
  const size = 100;
  await db.insert(artworks).values(
    Array.from({ length: size }, (_, index) => ({
      owner: anonymousOwner(),
      localId: `${index}`,
      title: "Lilies",
      artist: "Claude Monet",
      cropPath: `${index}.jpg`,
      savedAt: index,
    })),
  );
  jest.mocked(prepareWidgetPhoto).mockImplementation(async (path) => ({ uri: path, aspect: 1 }));
  const reads = jest.fn(Reflect.get);
  jest.mocked(writePublishedWidget).mockImplementationOnce((widget) => {
    mockPublished = widget;
    for (const [index, artwork] of widget.ready.entries()) widget.ready[index] = new Proxy(artwork, { get: reads });
  });
  const view = await renderCollection();
  expect(view.result.current.prepared).toHaveLength(size);
  expect(reads).toHaveBeenCalled();
  // Looking for each artwork from the start of the list would read about size * size / 2 ids.
  expect(reads.mock.calls.filter(([, key]) => key === "id").length).toBeLessThan(10 * size);
});

it("shows the whole collection while the chosen visit is gone and the chosen visit again once it is relinked", async () => {
  const owner = anonymousOwner();
  const source = { kind: "visit", id: "paris" } as const;
  await setSetting(widgetSettingsKey(owner), JSON.stringify({ source }));
  await db.insert(artworks).values({
    owner,
    localId: "monet",
    title: "Water Lilies",
    artist: "Claude Monet",
    cropPath: "monet.jpg",
    savedAt: 1,
  });
  const view = await renderCollection();
  expect(view.result.current.sourceUnavailable).toBe(true);
  expect(view.result.current.artworks).toEqual([expect.objectContaining({ id: "monet", visitId: undefined })]);
  expect(prepareWidgetPhoto).toHaveBeenLastCalledWith("monet.jpg", owner);
  expect(view.result.current.preferences.source).toEqual(source);
  expect(JSON.parse((await storedSettings())!)).toMatchObject({ source });
  await view.unmount();

  await db.insert(visits).values({
    owner,
    localId: "paris",
    venueId: "orangerie" as never,
    venueName: "Musée de l’Orangerie",
    visitedOn: "2026-06-14",
    timeZone: "Europe/Paris",
  });
  linkArtworkVisit("monet", "paris", owner);
  const restored = await renderCollection();
  expect(restored.result.current.sourceUnavailable).toBe(false);
  expect(restored.result.current.artworks).toEqual([expect.objectContaining({ id: "monet", visitId: "paris" })]);
});
