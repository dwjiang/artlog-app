import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { Alert, type AlertButton } from "react-native";

import { addArtworkPhoto, selectArtworkEncounters, selectVisitArtworkPhotos } from "@/db/repos/artwork-album";
import { insertSavedWork } from "@/db/repos/saved-works";
import { getVisit, listVisits, upsertVisit } from "@/db/repos/visits";
import { anonymousOwner, switchOwner } from "@/lib/account/owner-store";
import { pickerDate } from "@/lib/journal/visit-date";
import { dismissToast, useToast } from "@/lib/ui/toast";

import { AddToVisitScreen, VisitCreateScreen, VisitMuseumScreen } from "./visit-form-screens";

const mockBack = jest.fn();
const mockDismissTo = jest.fn();
const mockSearchByName = jest.fn();
const mockConfirmPlace = jest.fn();
const mockMove = jest.fn();
let mockFocused = true;
const mockMovingVisit = {
  localId: "visit-1",
  owner: "device:test-installation",
  venueId: "museum",
  venueName: "Museum of Art",
  visitedOn: "2026-09-16",
  timeZone: "Asia/Tokyo",
};
let mockSavedId: string | undefined;
let mockVenueId: string | undefined;
let mockSavedIds: string | undefined;
let mockCapturedAt: string | undefined;
let mockPhotoIds: string | undefined;
const mockVisitForSave = jest.fn();
const mockVenue = {
  id: "museum",
  name: "Museum of Art",
  city: "New York",
  lat: 40.78,
  lng: -73.96,
  country: "US",
  region: "new-york",
};
const mockIsland = {
  id: "island",
  name: "Island Museum",
  lat: -19.05,
  lng: -169.92,
  region: "country:NU",
};
jest.mock("expo-crypto", () => ({
  randomUUID: () => jest.requireActual("node:crypto").randomUUID(),
}));
jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("@/lib/venue/search-venues", () => ({
  MUSEUM_SEARCH_LIMIT: 30,
  searchVenues: async (query: string) => (/^fr/i.test(query) ? [] : [mockVenue, mockIsland]),
}));
jest.mock("../../../modules/poi-search/src", () => ({
  getPoiSearch: () => ({
    searchByName: (...args: unknown[]) => mockSearchByName(...args),
  }),
}));
jest.mock("@/lib/venue/use-venue", () => ({
  useVenue: () => ({ fix: { lat: 37.77, lng: -122.42, at: 1 }, move: mockMove }),
  confirmPlace: (...args: unknown[]) => mockConfirmPlace(...args),
  visitForSave: (...args: unknown[]) => mockVisitForSave(...args),
}));
jest.mock("@/lib/journal/use-visits", () => ({
  useVisits: () => ({ owner: mockMovingVisit.owner, visits: [mockMovingVisit], loading: false }),
}));
const mockVenueMetadata = jest.fn();
jest.mock("@/lib/venue/venue-db", () => ({
  openVenueDb: async () => ({}),
  filterExcludedPlaces: async (_db: unknown, places: unknown[]) => places,
  venueMetadataForIds: (...args: unknown[]) => mockVenueMetadata(...args),
  onVenueMetadataChange: () => () => {},
}));
// Like Expo Router's removal prevention: a blocked removal goes to the screen's callback, whose `repeat` performs it.
let mockGuard: { prevented: boolean; onPrevented?: (event: { repeat: () => void }) => void } = { prevented: false };
const mockRemove = (remove: () => void) =>
  mockGuard.prevented ? mockGuard.onPrevented?.({ repeat: remove }) : remove();
jest.mock("expo-router", () => {
  const { Pressable, Text, View } = jest.requireActual("react-native");
  return {
    router: {
      back: () => mockRemove(mockBack),
      dismissTo: (...args: unknown[]) => mockRemove(() => mockDismissTo(...args)),
    },
    usePreventRemove: (prevented: boolean, onPrevented: (event: { repeat: () => void }) => void) => {
      mockGuard = { prevented, onPrevented };
      return () => {
        mockGuard.prevented = false;
      };
    },
    useFocusEffect: (effect: () => void) => jest.requireActual("react").useEffect(effect, []),
    useNavigation: () => {
      jest.requireActual("react").useEffect(
        () => () => {
          mockFocused = false;
        },
        [],
      );
      return { isFocused: () => mockFocused };
    },
    useRouter: () => ({ back: () => mockBack(), push: jest.fn() }),
    useLocalSearchParams: () => ({
      savedId: mockSavedId,
      venueId: mockVenueId,
      savedIds: mockSavedIds,
      visitId: mockMovingVisit.localId,
      capturedAt: mockCapturedAt,
      photoIds: mockPhotoIds,
    }),
    Stack: {
      Toolbar: Object.assign(View, {
        View,
        Button: ({ children, onPress, disabled }: { children: ReactNode; onPress: () => void; disabled?: boolean }) => (
          <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}>
            <Text>{children}</Text>
          </Pressable>
        ),
      }),
    },
  };
});
beforeEach(() => {
  dismissToast();
  mockGuard = { prevented: false };
  mockSavedId = undefined;
  mockVenueId = undefined;
  mockSavedIds = undefined;
  mockCapturedAt = undefined;
  mockPhotoIds = undefined;
  mockFocused = true;
  mockVisitForSave.mockReset();
  mockBack.mockClear();
  mockDismissTo.mockClear();
  mockSearchByName.mockReset().mockResolvedValue([]);
  mockConfirmPlace.mockReset();
  mockMove.mockReset().mockResolvedValue(undefined);
  mockVenueMetadata.mockReset().mockResolvedValue([mockVenue]);
  switchOwner(anonymousOwner(), "scope-form");
});
afterEach(() => dismissToast());
afterEach(() => jest.restoreAllMocks());
const alertButton = (alert: jest.SpyInstance, text: string) =>
  (alert.mock.lastCall as [string, undefined, AlertButton[]])[2].find((button) => button.text === text)!;
async function fill() {
  await fireEvent.changeText(screen.getByLabelText("Search museums"), "museum");
  await fireEvent.press(
    await screen.findByRole("button", {
      name: "Museum of Art, New York, United States",
    }),
  );
  await fireEvent.changeText(screen.getByLabelText("Visit date"), "2024-02-29T12:00:00");
}

it("creates repeat visits with fresh UUIDs, no artworks, a museum timezone, and notes", async () => {
  const first = await render(<VisitCreateScreen />);
  expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: /Public notes|Private notes/ })).toBeNull();
  await fill();
  await fireEvent.changeText(screen.getByLabelText("Notes"), "Private memory");
  await fireEvent.press(screen.getByRole("button", { name: "Add" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Visit saved.");
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  const firstVisit = (await listVisits())[0];
  expect(firstVisit).toMatchObject({
    visitedOn: "2024-02-29",
    timeZone: "America/New_York",
    reflection: "Private memory",
  });
  await first.unmount();
  await render(<VisitCreateScreen />);
  await fill();
  await fireEvent.press(screen.getByRole("button", { name: "Add" }));
  const repeats = await listVisits();
  expect(repeats).toHaveLength(2);
  expect(new Set(repeats.map((row) => row.localId)).size).toBe(2);
});

it("rejects future dates and clears form drafts when the owner changes", async () => {
  await render(<VisitCreateScreen />);
  await fill();
  await fireEvent.changeText(screen.getByLabelText("Visit date"), "2099-01-01T12:00:00");
  expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
  await fireEvent.changeText(screen.getByLabelText("Notes"), "Secret");
  await act(() => switchOwner("account:other", "scope-other"));
  expect(screen.getByLabelText("Notes")).toHaveTextContent("");
  expect(screen.getByLabelText("Search museums")).toBeOnTheScreen();
});

it("moves the default date back to the museum day when the device is already on the next day", async () => {
  // 10:00 UTC is the 16th everywhere east of UTC-10 but still the 15th on Niue (UTC-11).
  jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-09-16T10:00:00Z"));
  await render(<VisitCreateScreen />);
  await fireEvent.changeText(screen.getByLabelText("Search museums"), "island");
  await fireEvent.press(await screen.findByRole("button", { name: "Island Museum, Niue" }));
  expect(screen.getByLabelText("Visit date")).toHaveProp("value", pickerDate("2026-09-15").toISOString());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Add" })).toBeEnabled();
});

it("keeps a museum picked before the one the form opened on has loaded, with that museum's day", async () => {
  // 10:00 UTC on the 16th is still the 15th on Niue (UTC-11) but the 16th in New York.
  jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-09-16T10:00:00Z"));
  mockVenueId = "island";
  let load!: (rows: unknown[]) => void;
  mockVenueMetadata.mockReturnValueOnce(
    new Promise((resolve) => {
      load = resolve;
    }),
  );
  await render(<VisitCreateScreen />);
  await fireEvent.changeText(screen.getByLabelText("Search museums"), "museum");
  await fireEvent.press(await screen.findByRole("button", { name: "Museum of Art, New York, United States" }));
  await act(async () => load([mockIsland]));
  expect(screen.getByText("Museum of Art")).toBeOnTheScreen();
  expect(screen.queryByText("Island Museum")).toBeNull();
  expect(screen.getByLabelText("Visit date")).toHaveProp("value", pickerDate("2026-09-16").toISOString());
});

it("keeps the museum search open when the museum the form opened on loads after Change museum", async () => {
  mockVenueId = "island";
  let load!: (rows: unknown[]) => void;
  mockVenueMetadata.mockReturnValueOnce(
    new Promise((resolve) => {
      load = resolve;
    }),
  );
  await render(<VisitCreateScreen />);
  await fireEvent.changeText(screen.getByLabelText("Search museums"), "museum");
  await fireEvent.press(await screen.findByRole("button", { name: "Museum of Art, New York, United States" }));
  await fireEvent.press(screen.getByRole("button", { name: "Change museum" }));
  await act(async () => load([mockIsland]));
  expect(screen.getByLabelText("Search museums")).toBeOnTheScreen();
  expect(screen.queryByText("Island Museum")).toBeNull();
  expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
});

it("creates a linked visit and returns to that artwork in its new visit context", async () => {
  mockSavedId = "linked-work";
  await insertSavedWork({
    localId: mockSavedId,
    title: "Garden",
    artist: "Artist",
    savedAt: 1,
  });
  await render(<VisitCreateScreen />);
  await fill();
  await fireEvent.press(screen.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(mockDismissTo).toHaveBeenCalled());
  const { params } = mockDismissTo.mock.calls[0][0];
  expect(params.savedId).toBe(mockSavedId);
  expect(await getVisit(params.visitId)).toMatchObject({
    venueName: "Museum of Art",
  });
  expect(selectArtworkEncounters().all()).toContainEqual(
    expect.objectContaining({
      savedLocalId: mockSavedId,
      visitLocalId: params.visitId,
      deletedAt: null,
    }),
  );
  expect(mockBack).not.toHaveBeenCalled();
});

it("cancels a pending linked visit without creating a visit or encounter", async () => {
  mockSavedId = "cancel-work";
  await insertSavedWork({
    localId: mockSavedId,
    title: "Garden",
    artist: "Artist",
    savedAt: 1,
  });
  const before = (await listVisits()).length;
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  await render(<VisitCreateScreen />);
  await fill();
  await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
  expect(mockBack).not.toHaveBeenCalled();
  await act(() => alertButton(alert, "Discard Edits").onPress?.());
  expect(mockBack).toHaveBeenCalledTimes(1);
  expect(await listVisits()).toHaveLength(before);
  expect(
    selectArtworkEncounters()
      .all()
      .some((entry) => entry.savedLocalId === mockSavedId),
  ).toBe(false);
});

describe("leaving Add visit", () => {
  let alert: jest.SpyInstance;
  beforeEach(() => {
    alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  });

  it("closes without asking before anything is picked or typed, even with the museum it opened on", async () => {
    mockVenueId = "museum";
    await render(<VisitCreateScreen />);
    expect(await screen.findByRole("button", { name: "Change museum" })).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(alert).not.toHaveBeenCalled();
  });

  it.each([
    ["a chosen museum", () => fill()],
    ["a changed date", () => fireEvent.changeText(screen.getByLabelText("Visit date"), "2024-02-29T12:00:00")],
    ["typed notes", () => fireEvent.changeText(screen.getByLabelText("Notes"), "Rainy afternoon")],
  ])("asks before Cancel or a swipe throws away %s, and keeps the form to keep editing", async (_edit, edit) => {
    await render(<VisitCreateScreen />);
    await edit();
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(alert).toHaveBeenCalledWith("Discard your edits?", undefined, expect.any(Array));
    await act(() => alertButton(alert, "Keep Editing").onPress?.());
    expect(mockBack).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Add" })).toBeOnTheScreen();
  });

  it("closes after adding the visit without asking", async () => {
    await render(<VisitCreateScreen />);
    await fill();
    await fireEvent.changeText(screen.getByLabelText("Notes"), "Rainy afternoon");
    await fireEvent.press(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect(alert).not.toHaveBeenCalled();
  });
});

describe("a museum our table does not know", () => {
  const place = {
    name: "Fraenkel Gallery",
    lat: 37.79,
    lng: -122.4,
    category: "store",
    city: "San Francisco",
    country: "US",
    distanceMeters: 1200,
  };
  const row = {
    id: "id-fraenkel",
    key: "poi:1",
    name: "Fraenkel Gallery",
    lat: 37.79,
    lng: -122.4,
    website: null,
    region: "country:US",
    city: "San Francisco",
    cityKey: null,
    country: "US",
  };

  it("falls back to Apple Maps near the last fix and adds the chosen place as the museum for this visit", async () => {
    mockSearchByName.mockResolvedValue([place]);
    mockConfirmPlace.mockResolvedValue(row);
    await render(<VisitCreateScreen />);
    await fireEvent.changeText(screen.getByLabelText("Search museums"), "fraenkel");
    expect(await screen.findByRole("header", { name: "From Apple Maps" })).toBeOnTheScreen();
    expect(mockSearchByName).toHaveBeenCalledWith("fraenkel", 37.77, -122.42);
    await fireEvent.press(
      screen.getByRole("button", {
        name: "Fraenkel Gallery, San Francisco, United States",
      }),
    );
    await waitFor(() =>
      expect(mockConfirmPlace).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "poi",
          name: "Fraenkel Gallery",
          lat: 37.79,
          lng: -122.4,
          city: "San Francisco",
          country: "US",
        }),
        expect.any(Function),
      ),
    );
    expect(await screen.findByRole("button", { name: "Change museum" })).toBeOnTheScreen();
    expect(screen.getByText("Fraenkel Gallery")).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByLabelText("Visit date"), "2024-02-29T12:00:00");
    await fireEvent.press(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect((await listVisits()).find((row) => row.venueId === "id-fraenkel")).toMatchObject({
      venueName: "Fraenkel Gallery",
      visitedOn: "2024-02-29",
      timeZone: "America/Los_Angeles",
    });
  });

  it("does not ask Apple Maps while our table has matches or the name is too short", async () => {
    await render(<VisitCreateScreen />);
    await fireEvent.changeText(screen.getByLabelText("Search museums"), "museum");
    await screen.findByRole("button", {
      name: "Museum of Art, New York, United States",
    });
    await fireEvent.changeText(screen.getByLabelText("Search museums"), "fr");
    expect(await screen.findByText("No museums found.")).toBeOnTheScreen();
    expect(screen.getByText("Type more of the name to search Apple Maps too.")).toBeOnTheScreen();
    expect(mockSearchByName).not.toHaveBeenCalled();
  });

  it("keeps the last results on screen while the next search runs, but not across a cleared field", async () => {
    const answers: ((places: unknown[]) => void)[] = [];
    mockSearchByName.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    await render(<VisitCreateScreen />);
    await fireEvent.changeText(screen.getByLabelText("Search museums"), "museum");
    const tableRow = { name: "Museum of Art, New York, United States" };
    await screen.findByRole("button", tableRow);
    await fireEvent.changeText(screen.getByLabelText("Search museums"), "fraenkel");
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(screen.getByRole("button", tableRow)).toBeOnTheScreen();
    expect(screen.queryByRole("progressbar", { name: "Searching museums…" })).toBeNull();
    await act(async () => answers[0]([place]));
    expect(
      await screen.findByRole("button", { name: "Fraenkel Gallery, San Francisco, United States" }),
    ).toBeOnTheScreen();
    expect(screen.queryByRole("button", tableRow)).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: "Clear search" }));
    await fireEvent.changeText(screen.getByLabelText("Search museums"), "fraenkel gallery");
    expect(screen.getByRole("progressbar", { name: "Searching museums…" })).toBeOnTheScreen();
    expect(screen.queryByRole("header", { name: "From Apple Maps" })).toBeNull();
  });

  it("searches in place of an earlier query's empty or failed answer until the new query answers", async () => {
    const answers: { resolve: (places: unknown[]) => void; reject: (cause: Error) => void }[] = [];
    mockSearchByName.mockImplementation(() => new Promise((resolve, reject) => answers.push({ resolve, reject })));
    const searching = { name: "Searching museums…" };
    await render(<VisitCreateScreen />);
    await fireEvent.changeText(screen.getByLabelText("Search museums"), "fraenkel");
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => answers[0].resolve([]));
    expect(await screen.findByText("No museums found.")).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByLabelText("Search museums"), "fraenkel g");
    expect(screen.queryByText("No museums found.")).toBeNull();
    expect(screen.getByRole("progressbar", searching)).toBeOnTheScreen();
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => answers[1].reject(new Error("offline")));
    expect(await screen.findByText("Apple Maps could not be reached. Try again.")).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByLabelText("Search museums"), "fraenkel ga");
    expect(screen.queryByText("Apple Maps could not be reached. Try again.")).toBeNull();
    expect(screen.getByRole("progressbar", searching)).toBeOnTheScreen();
    await waitFor(() => expect(answers).toHaveLength(3));
    await act(async () => answers[2].resolve([place]));
    expect(
      await screen.findByRole("button", { name: "Fraenkel Gallery, San Francisco, United States" }),
    ).toBeOnTheScreen();
    expect(screen.queryByRole("progressbar", searching)).toBeNull();
  });

  it("offers a retry when Apple Maps fails, naming Apple Maps rather than the table that answered", async () => {
    mockSearchByName.mockRejectedValueOnce(new Error("offline")).mockResolvedValue([place]);
    await render(<VisitCreateScreen />);
    await fireEvent.changeText(screen.getByLabelText("Search museums"), "fraenkel");
    expect(await screen.findByText("Apple Maps could not be reached. Try again.")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", {
        name: "Fraenkel Gallery, San Francisco, United States",
      }),
    ).toBeOnTheScreen();
  });

  it("keeps the search open and offers retry when an Apple Maps museum cannot be added", async () => {
    await render(<VisitCreateScreen />);
    await fireEvent.changeText(screen.getByLabelText("Search museums"), "fraenkel");
    expect(await screen.findByText("No museums found.")).toBeOnTheScreen();
    expect(screen.queryByRole("header", { name: "From Apple Maps" })).toBeNull();
    mockSearchByName.mockResolvedValue([place]);
    mockConfirmPlace.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(row);
    await fireEvent.changeText(screen.getByLabelText("Search museums"), "fraenkel gallery");
    await fireEvent.press(
      await screen.findByRole("button", {
        name: "Fraenkel Gallery, San Francisco, United States",
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t add this museum.");
    expect(screen.getByLabelText("Search museums")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    await fireEvent.press(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("button", { name: "Add" })).toBeEnabled();
  });
});

describe("changing a visit's museum", () => {
  it("moves the visit to the chosen museum without specifying a new date", async () => {
    switchOwner(mockMovingVisit.owner);
    await render(<VisitMuseumScreen />);
    await fireEvent.changeText(screen.getByLabelText("Search museums"), "island");
    await fireEvent.press(await screen.findByRole("button", { name: "Island Museum, Niue" }));
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect(mockMove).toHaveBeenCalledWith("visit-1", {
      venueId: "island",
      venueName: "Island Museum",
      timeZone: "Pacific/Niue",
    });
  });

  it("closes without a change for the same museum and keeps the search open when the move fails", async () => {
    switchOwner(mockMovingVisit.owner);
    await render(<VisitMuseumScreen />);
    await fireEvent.changeText(screen.getByLabelText("Search museums"), "museum");
    await fireEvent.press(await screen.findByRole("button", { name: "Museum of Art, New York, United States" }));
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockMove).not.toHaveBeenCalled();
    mockMove.mockRejectedValueOnce(new Error("disk full"));
    await fireEvent.press(screen.getByRole("button", { name: "Island Museum, Niue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t change the museum.");
    expect(mockBack).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(2));
  });

  it("still moves the visit from a retained Retry after the chooser closes, without navigating again", async () => {
    switchOwner(mockMovingVisit.owner);
    mockMove.mockRejectedValueOnce(new Error("disk full"));
    const toast = await renderHook(useToast);
    const rendered = await render(<VisitMuseumScreen />);
    await fireEvent.changeText(screen.getByLabelText("Search museums"), "island");
    await fireEvent.press(await screen.findByRole("button", { name: "Island Museum, Niue" }));
    await waitFor(() => expect(toast.result.current?.action?.label).toBe("Retry"));
    const retry = toast.result.current?.action?.onPress;
    await fireEvent.press(screen.getByText("Cancel"));
    await rendered.unmount();
    await act(async () => retry?.());
    expect(mockMove).toHaveBeenCalledTimes(2);
    expect(mockMove).toHaveBeenLastCalledWith("visit-1", {
      venueId: "island",
      venueName: "Island Museum",
      timeZone: "Pacific/Niue",
    });
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it("lets the chooser move the visit again after an owner change interrupted a move", async () => {
    switchOwner(mockMovingVisit.owner);
    let finish!: () => void;
    mockMove.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    await render(<VisitMuseumScreen />);
    await fireEvent.changeText(screen.getByLabelText("Search museums"), "island");
    await fireEvent.press(await screen.findByRole("button", { name: "Island Museum, Niue" }));
    await act(() => switchOwner("account:other", "scope-other"));
    await act(async () => finish());
    expect(mockBack).not.toHaveBeenCalled();
    await act(() => switchOwner(mockMovingVisit.owner));
    await fireEvent.press(screen.getByRole("button", { name: "Island Museum, Niue" }));
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect(mockMove).toHaveBeenCalledTimes(2);
  });
});

it.each(["cancel", "dismiss"])("%s ignores a pending Apple Maps choice after leaving the sheet", async (method) => {
  mockSearchByName.mockResolvedValue([
    { name: "Fraenkel Gallery", lat: 37.79, lng: -122.4, city: "San Francisco", country: "US", category: "artGallery" },
  ]);
  let finish!: (row: typeof mockIsland) => void;
  mockConfirmPlace.mockImplementation((_place, wanted) =>
    new Promise<typeof mockIsland>((resolve) => {
      finish = resolve;
    }).then((row) => (wanted() ? row : undefined)),
  );
  const rendered = await render(<VisitMuseumScreen />);
  await fireEvent.changeText(screen.getByLabelText("Search museums"), "fraenkel");
  await fireEvent.press(await screen.findByRole("button", { name: "Fraenkel Gallery, San Francisco, United States" }));
  if (method === "cancel") await fireEvent.press(screen.getByText("Cancel"));
  else await rendered.unmount();
  await act(async () => finish(mockIsland));
  expect(mockMove).not.toHaveBeenCalled();
  expect(mockBack).toHaveBeenCalledTimes(method === "cancel" ? 1 : 0);
});

it("frees the museum list once an Apple Maps choice is dropped because the owner changed", async () => {
  mockSearchByName.mockResolvedValue([
    { name: "Fraenkel Gallery", lat: 37.79, lng: -122.4, city: "San Francisco", country: "US", category: "artGallery" },
  ]);
  let finish!: (row: typeof mockIsland) => void;
  mockConfirmPlace.mockImplementation((_place, wanted) =>
    new Promise<typeof mockIsland>((resolve) => {
      finish = resolve;
    }).then((row) => (wanted() ? row : undefined)),
  );
  await render(<AddToVisitScreen />);
  await fireEvent.changeText(screen.getByLabelText("Search museums"), "fraenkel");
  const gallery = { name: "Fraenkel Gallery, San Francisco, United States" };
  await fireEvent.press(await screen.findByRole("button", gallery));
  expect(screen.getByRole("button", gallery)).toBeDisabled();
  await act(() => switchOwner("account:other", "scope-other"));
  await act(async () => finish(mockIsland));
  expect(screen.getByRole("button", gallery)).toBeEnabled();
  expect(screen.queryByText("Adding this museum…")).toBeNull();
  expect(mockVisitForSave).not.toHaveBeenCalled();
});

it("files saves that named no museum under the chosen museum’s visit for their day", async () => {
  mockSavedIds = "missed-a,missed-b";
  await insertSavedWork({ localId: "missed-a", title: "Garden", artist: "Artist", savedAt: 2 });
  await insertSavedWork({ localId: "missed-b", title: "Pond", artist: "Artist", savedAt: 1 });
  const visit = {
    localId: "00000000-0000-4000-8000-00000000b001",
    venueId: "museum" as never,
    venueName: "Museum of Art",
    visitedOn: "2024-02-29",
    timeZone: "America/New_York",
    visibility: "private" as const,
  };
  mockVisitForSave.mockImplementation(async () => {
    await upsertVisit(visit);
    return { ...visit, startedAt: 1 };
  });
  await render(<AddToVisitScreen />);
  await fireEvent.changeText(screen.getByLabelText("Search museums"), "museum");
  await fireEvent.press(await screen.findByRole("button", { name: "Museum of Art, New York, United States" }));
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  expect(mockVisitForSave.mock.calls).toEqual([
    ["museum", 1, { past: true }],
    ["museum", 2, { past: true }],
  ]);
  expect(
    selectArtworkEncounters()
      .all()
      .filter((entry) => entry.visitLocalId === visit.localId)
      .map((entry) => entry.savedLocalId)
      .sort(),
  ).toEqual(["missed-a", "missed-b"]);
});

it("keeps the rescan's date and photos through the museum chooser", async () => {
  mockSavedIds = "rescanned";
  mockCapturedAt = "2000";
  mockPhotoIds = "new-photo";
  await insertSavedWork({
    localId: "rescanned",
    title: "Garden",
    artist: "Artist",
    savedAt: 1000,
    photoPath: "old.jpg",
  });
  addArtworkPhoto({ localId: "new-photo", savedLocalId: "rescanned", kind: "full", capturedAt: 2000, path: "new.jpg" });
  const visit = {
    localId: "00000000-0000-4000-8000-00000000b003",
    venueId: "museum" as never,
    venueName: "Museum of Art",
    visitedOn: "1970-01-01",
    timeZone: "UTC",
    startedAt: 2000,
  };
  mockVisitForSave.mockImplementation(async () => {
    await upsertVisit(visit);
    return visit;
  });
  await render(<AddToVisitScreen />);
  await fireEvent.changeText(screen.getByLabelText("Search museums"), "museum");
  await fireEvent.press(await screen.findByRole("button", { name: "Museum of Art, New York, United States" }));
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  expect(mockVisitForSave).toHaveBeenCalledWith("museum", 2000, { past: true });
  expect(
    selectVisitArtworkPhotos("rescanned", visit.localId)
      .all()
      .map((photo) => photo.localId),
  ).toEqual(["new-photo"]);
});

describe("leaving the add-to-visit chooser", () => {
  let sequence = 0;
  const visit = {
    localId: "00000000-0000-4000-8000-00000000b002",
    venueId: "museum" as never,
    venueName: "Museum of Art",
    visitedOn: "2024-02-29",
    timeZone: "America/New_York",
    visibility: "private" as const,
    startedAt: Date.parse("2024-02-29T16:00:00Z"),
  };
  async function choose() {
    mockSavedIds = `leaving-${++sequence}`;
    await insertSavedWork({ localId: mockSavedIds, title: "Garden", artist: "Artist", savedAt: visit.startedAt });
    await upsertVisit(visit);
    const rendered = await render(<AddToVisitScreen />);
    await fireEvent.changeText(screen.getByLabelText("Search museums"), "museum");
    await fireEvent.press(await screen.findByRole("button", { name: "Museum of Art, New York, United States" }));
    return rendered;
  }

  it.each(["dismissed", "covered"])("does not pop the current screen when a %s chooser finishes", async (state) => {
    let finish!: (value: typeof visit) => void;
    mockVisitForSave.mockImplementationOnce(() => new Promise<typeof visit>((resolve) => (finish = resolve)));
    const rendered = await choose();
    if (state === "dismissed") await rendered.unmount();
    else mockFocused = false;
    await act(() => finish(visit));
    expect(mockBack).not.toHaveBeenCalled();
    expect(selectArtworkEncounters().all()).toContainEqual(
      expect.objectContaining({ savedLocalId: mockSavedIds, visitLocalId: visit.localId }),
    );
  });

  it("allows a retained Retry to finish without navigating after the chooser closes", async () => {
    mockVisitForSave.mockRejectedValueOnce(new Error("disk full")).mockResolvedValueOnce(visit);
    const toast = await renderHook(useToast);
    const rendered = await choose();
    await waitFor(() => expect(toast.result.current?.action?.label).toBe("Retry"));
    const retry = toast.result.current?.action?.onPress;
    await rendered.unmount();
    await act(() => retry?.());
    expect(selectArtworkEncounters().all()).toContainEqual(
      expect.objectContaining({ savedLocalId: mockSavedIds, visitLocalId: visit.localId }),
    );
    expect(mockBack).not.toHaveBeenCalled();
  });
});
