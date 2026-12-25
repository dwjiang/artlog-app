import * as Sentry from "@sentry/react-native";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { router } from "expo-router";
import { Stack } from "expo-router/stack";
import { renderRouter } from "expo-router/testing-library";
import { Profiler } from "react";
import {
  AccessibilityInfo,
  Alert,
  DeviceEventEmitter,
  ScrollView,
  Text,
  View,
  type HostInstance,
  type ViewInstance,
} from "react-native";

import * as visits from "@/db/repos/visits";
import { switchOwner } from "@/lib/account/owner-store";
import type { VisitSummary } from "@/lib/journal/visit-summaries";

import { VisitBand } from "./visit-band";
import { VisitDetailScreen } from "./visit-detail-screen";

jest.mock("expo-router", () => {
  const actual = jest.requireActual("expo-router");
  const React = jest.requireActual("react");
  const { View, Text, Pressable } = jest.requireActual("react-native");
  const MenuAction = ({
    children,
    disabled,
    onPress,
  }: {
    children: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
    >
      <Text>{children}</Text>
    </Pressable>
  );
  return {
    ...actual,
    Stack: Object.assign((props: object) => React.createElement(actual.Stack, props), actual.Stack, {
      Toolbar: Object.assign(View, { Menu: View, MenuAction }),
    }),
  };
});
const mockCopy = jest.fn();
jest.mock("expo-clipboard", () => ({
  setStringAsync: (...args: unknown[]) => mockCopy(...args),
}));
/** Chooses a visibility and accepts the confirmation a published visit asks for. */
async function chooseVisibility(label: "Private" | "Friends" | "Public") {
  jest.mocked(Alert.alert).mockClear();
  await fireEvent.press(screen.getByRole("checkbox", { name: label }));
  const buttons = jest.mocked(Alert.alert).mock.calls.at(-1)?.[2];
  await act(() => buttons?.find((button) => button.style !== "cancel")?.onPress?.());
}
const chip = (label: "Private" | "Friends" | "Public") => screen.getByRole("checkbox", { name: label, checked: true });
const mockVisit = {
  visibility: "public",
  syncedAt: null,
  localId: "visit",
  owner: "device:test-installation",
  venueId: "museum",
  venueName: "Museum",
  visitedOn: "2024-02-29",
  timeZone: "America/New_York",
  location: "New York",
  reflection: "The afternoon light",
  startedAt: 1,
  endedAt: 5,
  works: [
    {
      localId: "painting",
      title: "Water Lilies",
      artist: "Claude Monet",
      cropPath: null,
    },
  ],
} as VisitSummary;
const mockEnd = jest.fn();
const mockDiscard = jest.fn();
const mockMove = jest.fn();
let mockOpenVisit: { localId: string } | undefined;
const mockVenueListeners = new Set<() => void>();
jest.mock("@/lib/venue/use-venue", () => {
  const { useSyncExternalStore } = jest.requireActual("react");
  const subscribe = (listener: () => void) => {
    mockVenueListeners.add(listener);
    return () => mockVenueListeners.delete(listener);
  };
  return {
    useVenue: () => {
      const open = useSyncExternalStore(subscribe, () => mockOpenVisit);
      return {
        end: mockEnd,
        discard: mockDiscard,
        move: mockMove,
        visit: open ? { ...mockVisit, ...open } : undefined,
      };
    },
  };
});
/** The open visit ends somewhere other than its detail screen: expiry, the visit band or another device. */
const endVisitElsewhere = () =>
  act(() => {
    mockOpenVisit = undefined;
    mockVisit.endedAt = 10;
    for (const listener of mockVenueListeners) listener();
  });
jest.mock("@/lib/venue/use-museum-photo", () => ({ useCurrentMuseumPhoto: () => undefined }));
jest.mock("@/lib/journal/use-visit-works", () => ({
  useVisitWorks: () => ({ works: mockVisit.works, loading: false }),
}));
const mockToast = jest.fn();
const mockErrorToast = jest.fn();
jest.mock("@/lib/ui/toast", () => ({
  ...jest.requireActual("@/lib/ui/toast"),
  showToast: (...args: unknown[]) => mockToast(...args),
  showErrorToast: (...args: unknown[]) => mockErrorToast(...args),
}));
let mockNetwork: { isConnected?: boolean } = {};
const mockNetworkListeners = new Set<() => void>();
jest.mock("expo-network", () => {
  const { useSyncExternalStore } = jest.requireActual("react");
  const subscribe = (listener: () => void) => {
    mockNetworkListeners.add(listener);
    return () => mockNetworkListeners.delete(listener);
  };
  return {
    ...jest.requireActual("expo-network"),
    useNetworkState: () => useSyncExternalStore(subscribe, () => mockNetwork),
  };
});
const changeNetwork = (isConnected: boolean) =>
  act(() => {
    mockNetwork = { isConnected };
    for (const listener of mockNetworkListeners) listener();
  });
let mockToken: string | null = null;
const mockLoad = jest.fn();
const mockFlush = jest.fn();
jest.mock("@/lib/account/collection-sync", () => ({
  flushJournal: () => mockFlush(),
}));
let mockSharingBusy = false;
let mockSharingError: string | undefined;
let mockProfileRequired = false;
let mockPublication: { status: string; audience: "private" | "friends" | "public"; postId: string | null } | null =
  null;
const published = (audience: "private" | "friends" | "public") => ({ status: "active", audience, postId: "post" });
const unposted = (audience: "private" | "friends" | "public") => ({ status: "private", audience, postId: null });
/** The visit as the journal last changed it while the screen is open. */
let mockChangedVisit: VisitSummary | undefined;
const mockJournalListeners = new Set<() => void>();
jest.mock("@/lib/journal/use-visits", () => {
  const { useSyncExternalStore } = jest.requireActual("react");
  const subscribe = (listener: () => void) => {
    mockJournalListeners.add(listener);
    return () => mockJournalListeners.delete(listener);
  };
  return {
    useVisits: () => ({
      owner: mockVisit.owner,
      visits: [useSyncExternalStore(subscribe, () => mockChangedVisit) ?? mockVisit],
      loading: false,
    }),
  };
});
const changeInJournal = (change: Partial<VisitSummary>) =>
  act(() => {
    mockChangedVisit = { ...(mockChangedVisit ?? mockVisit), ...change };
    for (const listener of mockJournalListeners) listener();
  });
jest.mock("@/lib/visits/use-visit-sharing", () => ({
  useVisitSharing: () => ({
    controller: { load: mockLoad, getSnapshot: () => ({ acknowledged: mockPublication }) },
    token: mockToken,
    acknowledged: mockPublication,
    busy: mockSharingBusy,
    error: mockSharingError,
    profileRequired: mockProfileRequired,
  }),
}));
jest.mock("@/components/loading-ring", () => ({ LoadingRing: () => null }));
/** The titles of the artworks and empty states drawn, in the order they reached the screen. */
const mockShown: string[] = [];
jest.mock("@/components/empty-state", () => {
  const { useLayoutEffect } = jest.requireActual("react");
  const actual = jest.requireActual("@/components/empty-state");
  return {
    ...actual,
    EmptyState: function EmptyState(props: { title: string }) {
      useLayoutEffect(() => void mockShown.push(props.title), [props.title]);
      return <actual.EmptyState {...props} />;
    },
  };
});
jest.mock("@/components/collection/saved-work-image", () => {
  const { useLayoutEffect } = jest.requireActual("react");
  return {
    SavedWorkImage: function SavedWorkImage({ title }: { title: string }) {
      useLayoutEffect(() => void mockShown.push(title), [title]);
      return null;
    },
  };
});
const mockMarkSeen = jest.fn();
jest.mock("@/lib/journal/visit-seen", () => ({
  markVisitSeen: (...args: unknown[]) => mockMarkSeen(...args),
}));

afterEach(async () => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  await act(() => DeviceEventEmitter.emit("keyboardDidHide"));
});
beforeEach(() => {
  mockNetwork = {};
  mockToken = null;
  mockSharingBusy = false;
  mockSharingError = undefined;
  mockProfileRequired = false;
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  mockVisit.works = [
    {
      localId: "painting",
      title: "Water Lilies",
      artist: "Claude Monet",
      cropPath: null,
    },
  ] as VisitSummary["works"];
  mockPublication = null;
  mockShown.length = 0;
  mockVisit.owner = "device:test-installation";
  mockVisit.endedAt = 5;
  mockVisit.visibility = "public";
  mockVisit.syncedAt = null;
  mockChangedVisit = undefined;
  mockEnd.mockReset().mockResolvedValue(undefined);
  mockDiscard.mockReset().mockResolvedValue(undefined);
  mockMove.mockReset().mockResolvedValue(undefined);
  mockOpenVisit = undefined;
  mockToast.mockClear();
  mockErrorToast.mockClear();
  mockLoad.mockReset().mockResolvedValue(true);
  mockCopy.mockReset();
  mockFlush.mockReset().mockResolvedValue(undefined);
  switchOwner(mockVisit.owner);
});

it("offers a way to the collection when a visit link opens without history and the visit is unavailable", async () => {
  const navigation = await renderRouter(
    {
      _layout: () => <Stack />,
      "journal/[visitId]": VisitDetailScreen,
      collection: () => <Text>My collection</Text>,
    },
    { initialUrl: "/journal/missing" },
  );
  expect(screen.getByRole("header", { name: "Visit unavailable." })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "View collection" }));
  await waitFor(() => expect(navigation.getPathname()).toBe("/collection"));
});

it("opens sign-in directly above a guest visit and preserves the visit when dismissed", async () => {
  const navigation = await renderRouter(
    {
      _layout: () => <Stack />,
      "journal/[visitId]": VisitDetailScreen,
      "sign-in": () => <Text>Sign in to share this visit</Text>,
    },
    { initialUrl: "/journal/visit" },
  );
  await fireEvent.press(screen.getByRole("button", { name: "Share Visit…" }));
  await waitFor(() => expect(navigation.getPathname()).toBe("/sign-in"));
  expect(navigation.getSearchParams()).toMatchObject({
    context: "visit",
    visitId: "visit",
  });
  await act(() => router.back());
  expect(navigation.getPathname()).toBe("/journal/visit");
  expect(screen.getByText("The afternoon light")).toBeOnTheScreen();
});

it("moves the visit to a picked date at its museum and opens the museum chooser from its name", async () => {
  const navigation = await renderRouter(
    {
      _layout: () => <Stack />,
      "journal/[visitId]": VisitDetailScreen,
      "visit-museum": () => <Text>Change museum</Text>,
    },
    { initialUrl: "/journal/visit" },
  );
  await fireEvent.changeText(screen.getByLabelText("Visit date"), "2024-02-20T12:00:00");
  await waitFor(() =>
    expect(mockMove).toHaveBeenCalledWith("visit", {
      venueId: "museum",
      venueName: "Museum",
      timeZone: "America/New_York",
      visitedOn: "2024-02-20",
    }),
  );
  mockMove.mockRejectedValueOnce(new Error("disk full"));
  await fireEvent.changeText(screen.getByLabelText("Visit date"), "2024-02-21T12:00:00");
  expect(await screen.findByRole("alert")).toHaveTextContent("The date could not be changed. Try again.");
  await fireEvent.press(screen.getByRole("button", { name: "Museum" }));
  await waitFor(() => expect(navigation.getPathname()).toBe("/visit-museum"));
  expect(navigation.getSearchParams()).toMatchObject({ visitId: "visit" });
});

it("shows a published visit's status and opens its post and link from the menu", async () => {
  mockVisit.owner = "account:test-account";
  mockPublication = published("public");
  mockCopy.mockResolvedValue(true);
  const navigation = await renderRouter(
    {
      _layout: () => <Stack />,
      "journal/[visitId]": VisitDetailScreen,
      "visit/[postId]": () => <Text>Public post</Text>,
    },
    { initialUrl: "/journal/visit" },
  );
  expect(chip("Public")).toBeOnTheScreen();
  expect(screen.getByText("Posted")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Edit Post…" })).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: /Link artwork/ })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Copy Link" }));
  expect(mockCopy).toHaveBeenCalledWith("artlog://visit/post");
  await waitFor(() => expect(mockToast).toHaveBeenCalledWith("Visit link copied."));
  await fireEvent.press(screen.getByRole("button", { name: "View Post" }));
  await waitFor(() => expect(navigation.getPathname()).toBe("/visit/post"));
  expect(screen.getByText("Public post")).toBeOnTheScreen();
});

it("hides the link for a private post and the share actions while a visit is being ended", async () => {
  mockVisit.owner = "account:test-account";
  mockVisit.visibility = "private";
  mockPublication = published("private");
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  expect(screen.getByRole("button", { name: "View Post" })).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Copy Link" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Save & end visit" })).toBeNull();
});

it("edits notes directly on the visit without navigating away or a save bar", async () => {
  const save = jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
  const navigation = await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  expect(screen.getByRole("header", { name: "Notes" })).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Save & end visit" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Edit note" }));
  expect(screen.queryByRole("button", { name: "Add a note" })).toBeNull();
  expect(navigation.getPathname()).toBe("/journal/visit");
  expect(screen.getByLabelText("Notes")).toHaveTextContent("The afternoon light");
  expect(screen.getByRole("link", { name: "Water Lilies, Claude Monet" })).toBeOnTheScreen();
  expect(screen.getAllByRole("button", { name: "Save note" })).toHaveLength(1);
  await fireEvent.changeText(screen.getByLabelText("Notes"), "Latest private note");
  await fireEvent.press(screen.getByRole("button", { name: "Save note" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith("visit", { reflection: "Latest private note" }, mockVisit.owner, { sync: true }),
  );
  expect(screen.getByText("Latest private note")).toBeOnTheScreen();
  expect(mockEnd).not.toHaveBeenCalled();
});

it("scrolls the warning about an unsaved note above the keyboard while the person types", async () => {
  // Native layout puts the notes 420 pt down the content, 160 pt tall; the keyboard's top is at 600.
  const nativeScroll = {} as HostInstance;
  let height = 160;
  jest.spyOn(ScrollView.prototype, "getNativeScrollRef").mockReturnValue(nativeScroll);
  const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo").mockImplementation(() => {});
  jest.spyOn(View.prototype as ViewInstance, "measureLayout").mockImplementation((relativeTo, onSuccess) => {
    if (relativeTo === nativeScroll) onSuccess(16, 420, 370, height);
  });
  jest.spyOn(visits, "patchVisit").mockRejectedValue(new Error("disk full"));
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  await fireEvent.press(screen.getByRole("button", { name: "Edit note" }));
  const field = screen.getByLabelText("Notes");
  await fireEvent(field, "focus");
  const keyboard = { screenX: 0, screenY: 600, width: 402, height: 274 };
  await act(() => DeviceEventEmitter.emit("keyboardDidShow", { endCoordinates: keyboard }));
  await fireEvent.changeText(field, "The evening light");
  const warning = await screen.findByText("Your note could not be saved. Try again.");
  height = 240;
  scrollTo.mockClear();
  await fireEvent(warning, "layout", { nativeEvent: { layout: { x: 16, y: 420, width: 370, height } } });
  expect(scrollTo).toHaveBeenCalledWith({ y: 420 + height + 12 - 600, animated: true });
});

it("saves the latest note when navigating to an artwork before autosave runs", async () => {
  const save = jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
  const navigation = await renderRouter(
    {
      _layout: () => <Stack />,
      "journal/[visitId]": VisitDetailScreen,
      "saved/[savedId]": () => <Text>Saved painting</Text>,
    },
    { initialUrl: "/journal/visit" },
  );
  await fireEvent.press(screen.getByRole("button", { name: "Edit note" }));
  await fireEvent.changeText(screen.getByLabelText("Notes"), "A new memory");
  await fireEvent.press(screen.getByRole("link", { name: "Water Lilies, Claude Monet" }));
  await waitFor(() => expect(navigation.getPathname()).toBe("/saved/painting"));
  expect(save).toHaveBeenCalledWith("visit", { reflection: "A new memory" }, mockVisit.owner, {
    sync: true,
  });
});

const addNineArtworks = () => {
  mockVisit.works = [
    ...mockVisit.works,
    ...Array.from({ length: 9 }, (_, i) => ({
      ...mockVisit.works[0],
      localId: `extra-${i}`,
      title: `Other ${i}`,
      artist: "Other",
    })),
  ];
};

it("opens a long visit on its first artworks and draws the rest right after", async () => {
  addNineArtworks();
  await renderRouter(
    {
      _layout: () => <Stack />,
      "journal/[visitId]": () => (
        <Profiler id="visit" onRender={() => mockShown.push("(drawn)")}>
          <VisitDetailScreen />
        </Profiler>
      ),
    },
    { initialUrl: "/journal/visit" },
  );
  expect(mockShown.slice(0, 5)).toEqual(["Water Lilies", "Other 0", "Other 1", "Other 2", "(drawn)"]);
  expect(screen.getAllByRole("link")).toHaveLength(10);
});

it("shows all ten artworks and restores them after searching by artist and title", async () => {
  addNineArtworks();
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  expect(screen.getByPlaceholderText("Search this visit")).toBeOnTheScreen();
  expect(screen.getByText("10 artworks")).toBeOnTheScreen();
  expect(screen.getAllByRole("link")).toHaveLength(10);
  expect(screen.queryByRole("button", { name: "Search visit artworks" })).toBeNull();
  await fireEvent.changeText(screen.getByLabelText("Search visit artworks"), "Monet lilies");
  expect(screen.getByRole("link", { name: "Water Lilies, Claude Monet" })).toBeOnTheScreen();
  expect(screen.getAllByRole("link")).toHaveLength(1);
  await fireEvent.changeText(screen.getByLabelText("Search visit artworks"), "unmatched");
  expect(screen.queryByRole("link", { name: "Water Lilies, Claude Monet" })).toBeNull();
  expect(screen.getByText("No artworks found.")).toBeOnTheScreen();
  mockShown.length = 0;
  await fireEvent.press(screen.getByRole("button", { name: "Clear search" }));
  expect(mockShown).not.toContain("No artworks linked to this visit.");
  expect(screen.getByRole("link", { name: "Water Lilies, Claude Monet" })).toBeOnTheScreen();
  expect(screen.getByLabelText("Search visit artworks")).toHaveProp("value", "");
  expect(screen.getByPlaceholderText("Search this visit")).toBeOnTheScreen();
  expect(screen.getAllByRole("link")).toHaveLength(10);
});

it("shows every artwork again once unlinking leaves too few for the search field", async () => {
  addNineArtworks();
  const { works } = mockVisit;
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  await fireEvent.changeText(screen.getByLabelText("Search visit artworks"), "Monet");
  expect(screen.getAllByRole("link")).toHaveLength(1);
  await changeInJournal({ works: works.slice(1, 9) });
  expect(screen.getByText("8 artworks")).toBeOnTheScreen();
  expect(screen.queryByLabelText("Search visit artworks")).toBeNull();
  expect(screen.queryByText("No artworks found.")).toBeNull();
  expect(screen.getAllByRole("link")).toHaveLength(8);
  await changeInJournal({ works: works.slice(1) });
  expect(screen.getByLabelText("Search visit artworks")).toHaveProp("value", "");
  expect(screen.getAllByRole("link")).toHaveLength(9);
});

it("offers one Link artwork entry: the section header, or the empty state without artworks", async () => {
  const navigation = await renderRouter(
    {
      _layout: () => <Stack />,
      "journal/[visitId]": VisitDetailScreen,
      "link-artwork": () => <Text>Link an artwork</Text>,
    },
    { initialUrl: "/journal/visit" },
  );
  expect(screen.getAllByRole("button", { name: "Link artwork" })).toHaveLength(1);
  await fireEvent.press(screen.getByRole("button", { name: "Link artwork" }));
  await waitFor(() => expect(navigation.getPathname()).toBe("/link-artwork"));
  expect(navigation.getSearchParams()).toMatchObject({ visitId: "visit" });
  mockVisit.works = [];
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  expect(screen.getByText("No artworks linked to this visit.")).toBeOnTheScreen();
  expect(screen.getAllByRole("button", { name: "Link artwork" })).toHaveLength(1);
});

it("marks a closed visit as seen once it is opened, but not one still in progress", async () => {
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  expect(mockMarkSeen).toHaveBeenCalledWith("visit", "device:test-installation");
  mockMarkSeen.mockClear();
  mockVisit.endedAt = null;
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  expect(mockMarkSeen).not.toHaveBeenCalled();
});

it("defaults to Public before publishing and opens the share form from the menu", async () => {
  mockVisit.owner = "account:test-account";
  switchOwner(mockVisit.owner);
  mockPublication = unposted("public");
  const navigation = await renderRouter(
    {
      _layout: () => <Stack />,
      "journal/[visitId]": VisitDetailScreen,
      "visit-share/[visitId]/index": () => <Text>Share form</Text>,
    },
    { initialUrl: "/journal/visit" },
  );
  expect(chip("Public")).toBeOnTheScreen();
  expect(screen.getByText("Not posted yet")).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Save & end visit" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Share Visit…" }));
  await waitFor(() => expect(navigation.getPathname()).toBe("/visit-share/visit"));
});

it("saves Private for a guest directly without opening sharing", async () => {
  const save = jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
  const navigation = await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  await chooseVisibility("Private");
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalledWith("visit", { visibility: "private" }, mockVisit.owner);
  expect(mockFlush).not.toHaveBeenCalled();
  expect(navigation.getPathname()).toBe("/journal/visit");
});

it.each([
  ["Friends", "friends"],
  ["Public", undefined],
] as const)("asks a guest to sign in to share instead of making a visit %s", async (label, audience) => {
  mockVisit.visibility = "private";
  const save = jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
  const navigation = await renderRouter(
    {
      _layout: () => <Stack />,
      "journal/[visitId]": VisitDetailScreen,
      "sign-in": () => <Text>Sign in to share this visit</Text>,
    },
    { initialUrl: "/journal/visit" },
  );
  await fireEvent.press(screen.getByRole("checkbox", { name: label }));
  await waitFor(() => expect(navigation.getPathname()).toBe("/sign-in"));
  expect(navigation.getSearchParams()).toMatchObject({ context: "visit", visitId: "visit" });
  expect(navigation.getSearchParams().audience).toBe(audience);
  expect(save).not.toHaveBeenCalled();
  await act(() => router.back());
  expect(chip("Private")).toBeOnTheScreen();
});

it("returns a guest to the end review from sign-in, keeping the held note and the visit private", async () => {
  mockVisit.endedAt = null;
  mockVisit.visibility = "private";
  const save = jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
  const { navigation } = await openEndReview();
  await fireEvent.changeText(screen.getByLabelText("Notes"), "Before signing in");
  await fireEvent.press(screen.getByRole("checkbox", { name: "Public" }));
  await waitFor(() => expect(navigation.getPathname()).toBe("/sign-in"));
  expect(navigation.getSearchParams()).toEqual({ context: "visit" });
  // Signing in moves the journal to the account, so the note saves first; the visibility does not change.
  expect(save).toHaveBeenCalledWith("visit", { reflection: "Before signing in" }, mockVisit.owner, { sync: true });
  expect(save).not.toHaveBeenCalledWith("visit", { visibility: "public" }, mockVisit.owner);
  await act(() => router.back());
  expect(chip("Private")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Save & end visit" })).toBeOnTheScreen();
  expect(mockEnd).not.toHaveBeenCalled();
});

it("does not call a new unsynced private visit a pending privacy change", async () => {
  mockVisit.owner = "account:test-account";
  mockVisit.visibility = "private";
  mockVisit.syncedAt = null;
  mockPublication = unposted("private");
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  expect(chip("Private")).toBeOnTheScreen();
  expect(screen.getByText("Not posted yet")).toBeOnTheScreen();
  expect(screen.queryByText(/pending/i)).toBeNull();
});

it.each([
  ["while its sharing status loads", () => {}],
  ["when its sharing status could not load", () => (mockSharingError = "The request did not finish.")],
])("does not call a visit unposted %s", async (_, arrange) => {
  mockVisit.owner = "account:test-account";
  switchOwner(mockVisit.owner);
  arrange();
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  expect(chip("Public")).toBeOnTheScreen();
  expect(screen.queryByText("Not posted yet")).toBeNull();
  expect(screen.queryByText("Posted")).toBeNull();
});

it("does not claim a published visit is private while its privacy change is awaiting sync", async () => {
  mockVisit.owner = "account:test-account";
  mockVisit.visibility = "private";
  mockVisit.syncedAt = null;
  mockPublication = published("public");
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  expect(screen.getByText("Visibility change pending")).toBeOnTheScreen();
  expect(screen.queryByText("Posted")).toBeNull();
  expect(screen.queryByRole("button", { name: "Save & end visit" })).toBeNull();
});

it("offers a retry when a public visit’s shared version could not be checked", async () => {
  const speak = jest.spyOn(AccessibilityInfo, "announceForAccessibilityWithOptions");
  mockVisit.owner = "account:test-account";
  switchOwner(mockVisit.owner);
  mockSharingError = "The request did not finish. Your draft is kept. Check your connection and try again.";
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t check the shared version.");
  expect(speak).toHaveBeenCalledWith("Couldn’t check the shared version.", { priority: "low" });
  expect(screen.queryByText(/Your draft is kept/)).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Retry" }));
  expect(mockLoad).toHaveBeenCalledTimes(1);
});

it("checks the shared version again once the phone is back online", async () => {
  mockVisit.owner = "account:test-account";
  switchOwner(mockVisit.owner, "test-scope");
  mockToken = "token";
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  await changeNetwork(false);
  mockLoad.mockClear();
  await changeNetwork(true);
  expect(mockLoad).toHaveBeenCalledTimes(1);
});

it.each([
  ["a private visit", () => (mockVisit.visibility = "private")],
  ["an account without a profile", () => (mockProfileRequired = true)],
])("keeps a failed shared-version check quiet for %s", async (_, arrange) => {
  mockVisit.owner = "account:test-account";
  switchOwner(mockVisit.owner);
  mockSharingError = "Create a profile to continue.";
  arrange();
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

it("makes a published visit Private without asking and syncs it before refreshing publication state", async () => {
  mockVisit.owner = "account:test-account";
  switchOwner(mockVisit.owner);
  mockPublication = published("public");
  const save = jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  await chooseVisibility("Private");
  expect(Alert.alert).not.toHaveBeenCalled();
  await waitFor(() => expect(mockLoad).toHaveBeenCalledTimes(1));
  expect(save).toHaveBeenCalledWith("visit", { visibility: "private" }, mockVisit.owner);
  expect(mockFlush).toHaveBeenCalledTimes(1);
});

it("warns when a privacy change cannot sync and retries without toggling again", async () => {
  mockVisit.owner = "account:test-account";
  switchOwner(mockVisit.owner);
  const save = jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
  mockFlush.mockRejectedValueOnce(new Error("Offline"));
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  await chooseVisibility("Private");
  expect(screen.getByRole("alert")).toHaveTextContent(/A published visit may keep its previous visibility\./);
  expect(screen.getByText("Visibility change pending")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Retry visibility" }));
  await waitFor(() => expect(mockFlush).toHaveBeenCalledTimes(2));
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls.map((call) => call[1])).toEqual([{ visibility: "private" }, { visibility: "private" }]);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("drops the sync warning and rechecks the post once the change syncs by itself", async () => {
  mockVisit.owner = "account:test-account";
  switchOwner(mockVisit.owner);
  mockPublication = published("public");
  jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
  mockFlush.mockRejectedValueOnce(new Error("Offline"));
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  await chooseVisibility("Private");
  await changeInJournal({ visibility: "private" });
  expect(screen.getByRole("alert")).toHaveTextContent(/Visibility could not sync\./);
  expect(mockLoad).not.toHaveBeenCalled();
  await changeInJournal({ syncedAt: 2 });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry visibility" })).toBeNull();
  expect(screen.getByText("Posted")).toBeOnTheScreen();
  expect(mockLoad).toHaveBeenCalledTimes(1);
  mockPublication = published("private");
  await changeInJournal({ reflection: "A later note", syncedAt: null });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("Posted")).toBeOnTheScreen();
});

it("keeps the warning on a synced visit whose visibility change could not be saved", async () => {
  mockVisit.owner = "account:test-account";
  mockVisit.syncedAt = 1;
  switchOwner(mockVisit.owner);
  jest.spyOn(visits, "patchVisit").mockRejectedValueOnce(new Error("disk full"));
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  await chooseVisibility("Private");
  expect(chip("Public")).toBeOnTheScreen();
  expect(screen.getByRole("alert")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Retry visibility" })).toBeEnabled();
});

it("releases the visibility control if an offline sync never finishes", async () => {
  jest.useFakeTimers();
  mockVisit.owner = "account:test-account";
  switchOwner(mockVisit.owner);
  jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
  mockFlush.mockReturnValueOnce(new Promise(() => {}));
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  await chooseVisibility("Private");
  expect(screen.getByRole("checkbox", { name: "Public" })).toBeDisabled();
  expect(screen.getByText("Updating…")).toBeOnTheScreen();
  await act(() => jest.advanceTimersByTime(30_000));
  expect(screen.getByRole("button", { name: "Retry visibility" })).toBeEnabled();
  expect(screen.getByRole("checkbox", { name: "Public" })).toBeEnabled();
});

it("waits for pending notes to save before opening sharing", async () => {
  mockVisit.owner = "account:test-account";
  switchOwner(mockVisit.owner);
  let finish!: () => void;
  const save = jest.spyOn(visits, "patchVisit").mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const navigation = await renderRouter(
    {
      _layout: () => <Stack />,
      "journal/[visitId]": VisitDetailScreen,
      "visit-share/[visitId]/index": () => <Text>Share form</Text>,
    },
    { initialUrl: "/journal/visit" },
  );
  await fireEvent.press(screen.getByRole("button", { name: "Edit note" }));
  await fireEvent.changeText(screen.getByLabelText("Notes"), "Remember the blue room");
  await fireEvent.press(screen.getByRole("button", { name: "Share Visit…" }));
  expect(navigation.getPathname()).toBe("/journal/visit");
  await act(async () => finish());
  await waitFor(() => expect(navigation.getPathname()).toBe("/visit-share/visit"));
  expect(save).toHaveBeenCalledWith("visit", { reflection: "Remember the blue room" }, mockVisit.owner, { sync: true });
});

it("offers only Save & end visit on the open visit, ending it in one step", async () => {
  mockVisit.endedAt = null;
  mockVisit.visibility = "private";
  mockOpenVisit = { localId: "visit" };
  await renderRouter(
    { _layout: () => <Stack />, index: () => <Text>Home</Text>, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  expect(screen.queryByRole("button", { name: "Share Visit…" })).toBeNull();
  expect(chip("Private")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Save & end visit" }));
  await waitFor(() => expect(mockEnd).toHaveBeenCalledWith("visit"));
  expect(mockToast).toHaveBeenCalledWith("Visit saved.");
});

it.each(["ends", "saves its note"])(
  "saves the visit when sync starts for the same person while it %s",
  async (step) => {
    mockVisit.endedAt = null;
    mockVisit.visibility = "private";
    mockOpenVisit = { localId: "visit" };
    const startSync = async () => switchOwner(mockVisit.owner, "next-scope");
    const saveNote = jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
    (step === "ends" ? mockEnd : saveNote).mockImplementationOnce(startSync);
    const navigation = await renderRouter(
      { _layout: () => <Stack />, index: () => <Text>Home</Text>, "journal/[visitId]": VisitDetailScreen },
      { initialUrl: "/" },
    );
    await act(() => router.push({ pathname: "/journal/[visitId]", params: { visitId: "visit", endVisit: "true" } }));
    await fireEvent.changeText(screen.getByLabelText("Notes"), "Keep this memory");
    await fireEvent.press(screen.getByRole("button", { name: "Save & end visit" }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith("Visit saved."));
    expect(mockEnd).toHaveBeenCalledWith("visit");
    expect(navigation.getPathname()).toBe("/");
  },
);

it("discards the open visit after confirming, keeping its artworks, and goes back", async () => {
  mockVisit.endedAt = null;
  mockOpenVisit = { localId: "visit" };
  const navigation = await renderRouter(
    { _layout: () => <Stack />, index: () => <Text>Home</Text>, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/" },
  );
  await act(() => router.push({ pathname: "/journal/[visitId]", params: { visitId: "visit", endVisit: "true" } }));
  expect(screen.queryByRole("button", { name: "Delete Visit…" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Discard visit" }));
  const [title, message, buttons] = jest.mocked(Alert.alert).mock.calls.at(-1)!;
  expect([title, message]).toEqual(["Discard this visit?", "Its artworks and photos stay in your collection."]);
  await act(() => buttons?.find((button) => button.text === "Cancel")?.onPress?.());
  expect(mockDiscard).not.toHaveBeenCalled();
  await act(() => buttons?.find((button) => button.style === "destructive")?.onPress?.());
  expect(mockDiscard).toHaveBeenCalledWith("visit");
  expect(mockEnd).not.toHaveBeenCalled();
  expect(mockToast).toHaveBeenCalledWith("Visit discarded.");
  expect(navigation.getPathname()).toBe("/");
});

it("goes back from a discarded visit when sync starts for the same person meanwhile", async () => {
  mockVisit.endedAt = null;
  mockOpenVisit = { localId: "visit" };
  mockDiscard.mockImplementationOnce(async () => switchOwner(mockVisit.owner, "next-scope"));
  const navigation = await renderRouter(
    { _layout: () => <Stack />, index: () => <Text>Home</Text>, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/" },
  );
  await act(() => router.push({ pathname: "/journal/[visitId]", params: { visitId: "visit" } }));
  await fireEvent.press(screen.getByRole("button", { name: "Discard visit" }));
  await act(() => alertButton("Discard Visit")?.onPress?.());
  expect(mockToast).toHaveBeenCalledWith("Visit discarded.");
  expect(navigation.getPathname()).toBe("/");
});

it("discards the open visit mid-visit from the screen the visit band opens", async () => {
  mockVisit.endedAt = null;
  mockOpenVisit = { localId: "visit" };
  const navigation = await renderRouter({
    _layout: () => <Stack />,
    index: () => <VisitBand />,
    "journal/[visitId]": VisitDetailScreen,
  });
  await fireEvent.press(screen.getByRole("button", { name: "Visit open at Museum" }));
  await fireEvent.press(screen.getByRole("button", { name: "Discard visit" }));
  const buttons = jest.mocked(Alert.alert).mock.calls.at(-1)?.[2];
  await act(() => buttons?.find((button) => button.style === "destructive")?.onPress?.());
  expect(mockDiscard).toHaveBeenCalledWith("visit");
  expect(mockToast).toHaveBeenCalledWith("Visit discarded.");
  expect(navigation.getPathname()).toBe("/");
});

it("deletes a saved visit from its menu, warning that its post comes down", async () => {
  mockVisit.owner = "account:test-account";
  switchOwner(mockVisit.owner);
  mockPublication = published("public");
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  expect(screen.queryByRole("button", { name: "Discard visit" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Delete Visit…" }));
  const [title, message, buttons] = jest.mocked(Alert.alert).mock.calls.at(-1)!;
  expect([title, message]).toEqual([
    "Delete this visit?",
    "Its artworks and photos stay in your collection. Its post will be removed.",
  ]);
  await act(() => buttons?.find((button) => button.style === "destructive")?.onPress?.());
  expect(mockDiscard).toHaveBeenCalledWith("visit");
  expect(mockToast).toHaveBeenCalledWith("Visit deleted.");
});

it("holds Save & end visit and Discard while the open visit is being discarded, and frees them if it fails", async () => {
  mockVisit.endedAt = null;
  mockOpenVisit = { localId: "visit" };
  let fail!: (cause: Error) => void;
  mockDiscard.mockReturnValueOnce(
    new Promise<void>((_resolve, reject) => {
      fail = reject;
    }),
  );
  await renderRouter(
    { _layout: () => <Stack />, index: () => <Text>Home</Text>, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  await fireEvent.press(screen.getByRole("button", { name: "Discard visit" }));
  await act(() => alertButton("Discard Visit")?.onPress?.());
  expect(screen.getByRole("button", { name: "Save & end visit" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Discard visit" })).toBeDisabled();
  await act(async () => fail(new Error("Storage unavailable")));
  expect(screen.getByRole("button", { name: "Save & end visit" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Discard visit" })).toBeEnabled();
  expect(mockEnd).not.toHaveBeenCalled();
});

it("deletes the visit from a late Retry without closing the screen the person went on to", async () => {
  mockDiscard.mockRejectedValueOnce(new Error("Storage unavailable"));
  const navigation = await renderRouter(
    {
      _layout: () => <Stack />,
      index: () => <Text>Home</Text>,
      "journal/[visitId]": VisitDetailScreen,
      collection: () => <Text>My collection</Text>,
    },
    { initialUrl: "/" },
  );
  await act(() => router.push("/journal/visit"));
  await fireEvent.press(screen.getByRole("button", { name: "Delete Visit…" }));
  await act(() => alertButton("Delete Visit")?.onPress?.());
  const [message, retry] = mockErrorToast.mock.lastCall as [string, () => void];
  expect(message).toBe("Couldn’t delete the visit.");
  await act(() => router.back());
  await act(() => router.push("/collection"));
  await act(() => retry());
  expect(mockToast).toHaveBeenLastCalledWith("Visit deleted.");
  expect(navigation.getPathname()).toBe("/collection");
});

it("holds Share Visit and Delete Visit while a saved visit is being deleted", async () => {
  let finish!: () => void;
  mockDiscard.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  await renderRouter(
    { _layout: () => <Stack />, index: () => <Text>Home</Text>, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  await fireEvent.press(screen.getByRole("button", { name: "Delete Visit…" }));
  await act(() => alertButton("Delete Visit")?.onPress?.());
  expect(screen.getByRole("button", { name: "Share Visit…" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Delete Visit…" })).toBeDisabled();
  await act(async () => finish());
  expect(mockToast).toHaveBeenCalledWith("Visit deleted.");
});

it("lets the open visit change the museum scans match from its menu, but not from the end review", async () => {
  mockVisit.endedAt = null;
  mockOpenVisit = { localId: "visit" };
  const navigation = await renderRouter({
    _layout: () => <Stack />,
    index: () => <VisitBand />,
    "journal/[visitId]": VisitDetailScreen,
    "venue-picker": () => <Text>Museum chooser</Text>,
  });
  await fireEvent.press(screen.getByRole("button", { name: "Visit open at Museum" }));
  await fireEvent.press(screen.getByRole("button", { name: "Change Museum…" }));
  expect(navigation.getPathname()).toBe("/venue-picker");
  expect(navigation.getSearchParams()).toEqual({ mode: "change" });
  await act(() => router.back());
  await act(() => router.back());
  await fireEvent.press(screen.getByRole("button", { name: "End visit" }));
  expect(screen.getByRole("button", { name: "Save & end visit" })).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Change Museum…" })).toBeNull();
});

it("holds a visibility change on the open visit until Save & end visit, as the end review does", async () => {
  mockVisit.owner = "account:test-account";
  switchOwner(mockVisit.owner);
  mockVisit.endedAt = null;
  mockVisit.visibility = "private";
  mockOpenVisit = { localId: "visit" };
  const save = jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
  const navigation = await renderRouter(
    {
      _layout: () => <Stack />,
      "journal/[visitId]": VisitDetailScreen,
      "visit-share/[visitId]/index": () => <Text>Share form</Text>,
    },
    { initialUrl: "/journal/visit" },
  );
  await chooseVisibility("Public");
  expect(chip("Public")).toBeOnTheScreen();
  expect(save).not.toHaveBeenCalled();
  expect(mockFlush).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Save & end visit" }));
  await waitFor(() => expect(navigation.getPathname()).toBe("/visit-share/visit"));
  expect(save).toHaveBeenCalledWith("visit", { visibility: "public" }, "account:test-account");
  expect(mockEnd).toHaveBeenCalledWith("visit");
});

describe("a visibility held on the open visit when it ends elsewhere", () => {
  beforeEach(() => {
    mockVisit.owner = "account:test-account";
    switchOwner(mockVisit.owner);
    mockVisit.endedAt = null;
    mockVisit.visibility = "private";
    mockOpenVisit = { localId: "visit" };
  });

  it("applies the pick as a change to the closed visit and no longer counts it as an unsaved edit", async () => {
    mockPublication = unposted("private");
    const save = jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
    const navigation = await renderRouter(
      { _layout: () => <Stack />, index: () => <Text>Home</Text>, "journal/[visitId]": VisitDetailScreen },
      { initialUrl: "/" },
    );
    await act(() => router.push({ pathname: "/journal/[visitId]", params: { visitId: "visit" } }));
    await chooseVisibility("Friends");
    expect(save).not.toHaveBeenCalled();
    await endVisitElsewhere();
    await waitFor(() => expect(save).toHaveBeenCalledWith("visit", { visibility: "friends" }, mockVisit.owner));
    expect(mockFlush).toHaveBeenCalledTimes(1);
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Save & end visit" })).toBeNull();
    await act(() => router.back());
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(navigation.getPathname()).toBe("/");
  });

  it.each(["posted", "unreachable"])("checks a held wider audience when the post is %s on close", async (status) => {
    mockPublication = unposted("private");
    const save = jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
    await renderRouter(
      { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
      { initialUrl: "/journal/visit" },
    );
    await chooseVisibility("Public");
    mockVisit.visibility = "friends";
    mockLoad.mockImplementationOnce(async () => {
      if (status === "unreachable") return false;
      mockPublication = published("friends");
      return true;
    });
    await endVisitElsewhere();
    expect(mockLoad).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
    const [title, , buttons] = jest.mocked(Alert.alert).mock.calls[0];
    expect(title).toBe("Make this visit public?");
    await act(() => buttons?.find((button) => button.text === "Make Public")?.onPress?.());
    expect(save).toHaveBeenCalledWith("visit", { visibility: "public" }, mockVisit.owner);
  });

  it("keeps a remote change after a local visibility pick was undone", async () => {
    const save = jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
    await renderRouter(
      { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
      { initialUrl: "/journal/visit" },
    );
    await chooseVisibility("Friends");
    await chooseVisibility("Private");
    mockVisit.visibility = "friends";
    await endVisitElsewhere();
    expect(save).not.toHaveBeenCalled();
    expect(chip("Friends")).toBeOnTheScreen();
  });

  it("asks before showing a posted visit to more people, and keeps its visibility on Cancel", async () => {
    mockPublication = published("private");
    const save = jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
    await renderRouter(
      { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
      { initialUrl: "/journal/visit" },
    );
    await chooseVisibility("Public");
    expect(Alert.alert).not.toHaveBeenCalled();
    await endVisitElsewhere();
    const [title, , buttons] = jest.mocked(Alert.alert).mock.calls[0];
    expect(title).toBe("Make this visit public?");
    await act(() => buttons?.find((button) => button.text === "Cancel")?.onPress?.());
    expect(save).not.toHaveBeenCalled();
    expect(chip("Private")).toBeOnTheScreen();
  });
});

async function openEndReview() {
  mockOpenVisit = { localId: mockVisit.localId };
  const navigation = await renderRouter({
    _layout: () => <Stack />,
    index: () => <VisitBand />,
    "journal/[visitId]": VisitDetailScreen,
    "visit-share/[visitId]/index": () => <Text>Share form</Text>,
    "sign-in": () => <Text>Sign in to share this visit</Text>,
  });
  await fireEvent.press(screen.getByRole("button", { name: "End visit" }));
  return { navigation };
}

it("hides the end-visit Save while the keyboard is up and restores it after the keyboard closes", async () => {
  mockVisit.endedAt = null;
  await openEndReview();
  expect(screen.getByRole("button", { name: "Save & end visit" })).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Share Visit…" })).toBeNull();
  const keyboard = {
    duration: 250,
    easing: "keyboard",
    endCoordinates: { screenX: 0, screenY: 500, width: 390, height: 300 },
  };
  await act(() => DeviceEventEmitter.emit("keyboardWillShow", keyboard));
  expect(screen.queryByRole("button", { name: "Save & end visit" })).toBeNull();
  expect(screen.getByLabelText("Notes")).toBeOnTheScreen();
  await act(() => DeviceEventEmitter.emit("keyboardDidHide", keyboard));
  expect(screen.getByRole("button", { name: "Save & end visit" })).toBeOnTheScreen();
  expect(chip("Public")).toBeOnTheScreen();
});

/** The last alert's button named `text`. */
const alertButton = (text: string) =>
  jest
    .mocked(Alert.alert)
    .mock.calls.at(-1)?.[2]
    ?.find((button) => button.text === text);

it("asks before Back discards end-visit edits, then keeps the visit open", async () => {
  mockVisit.endedAt = null;
  const save = jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
  const { navigation } = await openEndReview();
  await fireEvent.changeText(screen.getByLabelText("Notes"), "Not ready to finish");
  await fireEvent(screen.getByLabelText("Notes"), "blur");
  await chooseVisibility("Private");
  expect(chip("Private")).toBeOnTheScreen();
  await act(() => router.back());
  expect(Alert.alert).toHaveBeenLastCalledWith("Discard your edits?", undefined, expect.any(Array));
  await act(() => alertButton("Keep Editing")?.onPress?.());
  expect(navigation.getPathname()).toBe("/journal/visit");
  expect(screen.getByLabelText("Notes")).toHaveDisplayValue("Not ready to finish");
  await act(() => router.back());
  await act(() => alertButton("Discard Edits")?.onPress?.());
  expect(navigation.getPathname()).toBe("/");
  expect(mockEnd).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "End visit" }));
  expect(screen.getByLabelText("Notes")).toHaveTextContent("The afternoon light");
  expect(chip("Public")).toBeOnTheScreen();
});

it.each([
  ["a typed note", () => fireEvent.changeText(screen.getByLabelText("Notes"), "Not ready to finish")],
  ["a held visibility", () => chooseVisibility("Private")],
])("asks before Back discards %s alone on the end review", async (_edit, edit) => {
  mockVisit.endedAt = null;
  const { navigation } = await openEndReview();
  await edit();
  jest.mocked(Alert.alert).mockClear();
  await act(() => router.back());
  expect(Alert.alert).toHaveBeenCalledWith("Discard your edits?", undefined, expect.any(Array));
  expect(navigation.getPathname()).toBe("/journal/visit");
});

it("goes back after a confirmed Discard visit without asking about the edits again", async () => {
  mockVisit.endedAt = null;
  const { navigation } = await openEndReview();
  await fireEvent.changeText(screen.getByLabelText("Notes"), "Not ready to finish");
  await fireEvent.press(screen.getByRole("button", { name: "Discard visit" }));
  await act(() => alertButton("Discard Visit")?.onPress?.());
  expect(mockDiscard).toHaveBeenCalledWith("visit");
  expect(navigation.getPathname()).toBe("/");
  expect(Alert.alert).not.toHaveBeenCalledWith("Discard your edits?", undefined, expect.any(Array));
});

it("leaves the end review on Back without asking while nothing changed", async () => {
  mockVisit.endedAt = null;
  const { navigation } = await openEndReview();
  await act(() => router.back());
  expect(navigation.getPathname()).toBe("/");
  expect(Alert.alert).not.toHaveBeenCalled();
});

it("saves and ends a private visit for an account without opening sharing", async () => {
  const owner = "account:test-account";
  mockVisit.owner = owner;
  switchOwner(owner);
  mockVisit.endedAt = null;
  const save = jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
  const { navigation } = await openEndReview();
  await fireEvent.changeText(screen.getByLabelText("Notes"), "A private memory");
  await chooseVisibility("Private");
  expect(save).not.toHaveBeenCalled();
  expect(mockEnd).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Save & end visit" }));
  await waitFor(() => expect(navigation.getPathname()).toBe("/"));
  expect(save).toHaveBeenCalledWith("visit", { reflection: "A private memory" }, owner, {
    sync: true,
  });
  expect(save).toHaveBeenCalledWith("visit", { visibility: "private" }, owner);
  expect(mockEnd).toHaveBeenCalledWith("visit");
  expect(mockToast).toHaveBeenCalledWith("Visit saved.");
});

it("ends a public visit on Save before opening sharing", async () => {
  mockVisit.owner = "account:test-account";
  switchOwner(mockVisit.owner);
  mockVisit.endedAt = null;
  const { navigation } = await openEndReview();
  let finish!: () => void;
  mockEnd.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  await fireEvent.press(screen.getByRole("button", { name: "Save & end visit" }));
  expect(navigation.getPathname()).toBe("/journal/visit");
  expect(screen.getByRole("button", { name: "Save & end visit" })).toBeDisabled();
  await fireEvent.press(screen.getByRole("button", { name: "Save & end visit" }));
  expect(mockEnd).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  await waitFor(() => expect(navigation.getPathname()).toBe("/visit-share/visit"));
  await act(() => router.back());
  expect(navigation.getSearchParams().endVisit).toBeUndefined();
});

it("keeps a failed end-visit save open and allows retry", async () => {
  mockVisit.endedAt = null;
  mockVisit.visibility = "private";
  mockEnd.mockRejectedValueOnce(new Error("Storage unavailable"));
  const { navigation } = await openEndReview();
  await fireEvent.press(screen.getByRole("button", { name: "Save & end visit" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t save visit. Try again.");
  expect(navigation.getPathname()).toBe("/journal/visit");
  await fireEvent.press(screen.getByRole("button", { name: "Save & end visit" }));
  await waitFor(() => expect(navigation.getPathname()).toBe("/"));
  expect(mockEnd).toHaveBeenCalledTimes(2);
});

it("keeps the visit open when its note cannot save", async () => {
  mockVisit.endedAt = null;
  jest.spyOn(visits, "patchVisit").mockRejectedValueOnce(new Error("Storage unavailable"));
  const { navigation } = await openEndReview();
  await fireEvent.changeText(screen.getByLabelText("Notes"), "Keep this memory");
  await fireEvent.press(screen.getByRole("button", { name: "Save & end visit" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Your note could not be saved. Try again.");
  expect(mockEnd).not.toHaveBeenCalled();
  expect(navigation.getPathname()).toBe("/journal/visit");
  expect(screen.getByLabelText("Notes")).toHaveTextContent("Keep this memory");
});

it("moves a published visit to Friends without asking and syncs it", async () => {
  mockVisit.owner = "account:test-account";
  switchOwner(mockVisit.owner);
  mockPublication = published("public");
  const save = jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  await chooseVisibility("Friends");
  expect(Alert.alert).not.toHaveBeenCalled();
  await waitFor(() => expect(mockLoad).toHaveBeenCalledTimes(1));
  expect(save).toHaveBeenCalledWith("visit", { visibility: "friends" }, mockVisit.owner);
  expect(mockFlush).toHaveBeenCalledTimes(1);
});

it.each([
  ["Public", "Visibility change pending"],
  ["Friends", "Posted"],
] as const)("labels an unsynced Friends visit whose published version is %s", async (audience, label) => {
  mockVisit.owner = "account:test-account";
  mockVisit.visibility = "friends";
  mockPublication = published(audience === "Public" ? "public" : "friends");
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  expect(chip("Friends")).toBeOnTheScreen();
  expect(screen.getByText(label)).toBeOnTheScreen();
});

it("saves a Friends choice when ending a visit and then opens sharing", async () => {
  mockVisit.owner = "account:test-account";
  switchOwner(mockVisit.owner);
  mockVisit.endedAt = null;
  mockVisit.visibility = "private";
  const save = jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
  const { navigation } = await openEndReview();
  await chooseVisibility("Friends");
  expect(save).not.toHaveBeenCalled();
  expect(chip("Friends")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Save & end visit" }));
  await waitFor(() => expect(navigation.getPathname()).toBe("/visit-share/visit"));
  expect(save).toHaveBeenCalledWith("visit", { visibility: "friends" }, mockVisit.owner);
  expect(mockEnd).toHaveBeenCalledWith("visit");
});

it("asks before a published Private visit is shown to friends", async () => {
  mockVisit.owner = "account:test-account";
  switchOwner(mockVisit.owner);
  mockVisit.visibility = "private";
  mockVisit.syncedAt = 1;
  mockPublication = published("private");
  const save = jest.spyOn(visits, "patchVisit").mockResolvedValue(undefined);
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit" },
  );
  await fireEvent.press(screen.getByRole("checkbox", { name: "Friends" }));
  expect(jest.mocked(Alert.alert).mock.calls[0][0]).toBe("Share this visit with friends?");
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "View Post" })).toBeOnTheScreen();
});

it("records a privacy-safe snapshot of the opened journal detail", async () => {
  jest.mocked(Sentry.addBreadcrumb).mockClear();
  await renderRouter(
    { _layout: () => <Stack />, "journal/[visitId]": VisitDetailScreen },
    { initialUrl: "/journal/visit?endVisit=true" },
  );
  expect(Sentry.addBreadcrumb).toHaveBeenCalledWith({
    category: "app",
    message: "visit.detail.snapshot",
    level: "info",
    data: { render_state: "ready", work_count: 1, end_review: true },
  });
});
