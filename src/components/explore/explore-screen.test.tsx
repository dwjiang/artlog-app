import type { MenuProps } from "@expo/ui/swift-ui";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import * as Notifications from "expo-notifications";
import { AppState, Linking, Platform } from "react-native";

import { chooseCity } from "@/lib/explore/use-explore";
import { offerNotifications } from "@/lib/notifications/offer";
import { playToggleHaptic } from "@/lib/ui/haptics";
import * as toast from "@/lib/ui/toast";
import type { VenueRow } from "@/lib/venue/resolve";

import { cardHeight } from "./__fixtures__/card-height";
import { bayArea, centralCalifornia, regions, SAN_JOSE, SF_MOMA } from "./__fixtures__/catalog";
import { settleList } from "./__fixtures__/settle-list";
import { EXHIBITION_CARD_WIDTH } from "./exhibition-card";
import { ExhibitionListScreen } from "./exhibition-list-screen";
import { ExhibitionScreen } from "./exhibition-screen";
import { ExploreScreen } from "./explore-screen";
import { shelfSnapProps } from "./explore-section";
import { FriendPicksScreen } from "./friend-picks-screen";
import { MuseumListScreen } from "./museum-list-screen";
import { MuseumScreen } from "./museum-screen";
import { MUSEUM_TILE_WIDTH } from "./museum-tile";
import { WantToSeeScreen } from "./want-to-see-screen";

const mockPush = jest.fn();
const mockRefresh = jest.fn();
const mockSavedRefresh = jest.fn();
const mockOpenBrowser = jest.fn(async (_url: string) => undefined);
const mockRequestRegion = jest.fn(async (_args: { region: string }) => null);
const mockSetWantToSee = jest.fn(async (_args: { exhibitionId: string; saved: boolean }) => null);
const mockSetMuseum = jest.fn(async (_args: { museumId: string; saved: boolean }) => null);
let mockSaved: string[] | Error | undefined;
let mockSavedMuseums: string[] | Error | undefined;
let mockFriendSaves: unknown[];
let mockOwner: string;
let mockServerScope: string | undefined;
let mockExhibitionReminders: boolean;
let mockParams: { timing?: string } = {};
let mockFix: { lat: number; lng: number } | undefined;
let mockOffline = false;
let mockFocused = true;
let mockFailure: Error | undefined;
let mockRegions: unknown[];
let mockHome: string | undefined;
let mockCityMuseums: Record<string, VenueRow[]>;
let mockNearby: VenueRow[];
let mockNeighborsPending: boolean;
let mockNeighborCatalog: typeof centralCalifornia;
let mockDiscoverable: Set<string> | null | undefined;
let mockVenueStatus: string;
let mockPermission: { granted: boolean; canAskAgain: boolean } | null;
const mockRequestPermission = jest.fn(async () => ({ granted: true, canAskAgain: true }));
const mockResolve = jest.fn(async () => ({}));
let mockCached: Map<string, unknown>;
// Reads not answered before stay unanswered, as a new subscription does until the server replies.
let mockNewReadsPending: boolean;
let mockMuseumPhotos: Map<string, unknown>;
// Stills last the app session, so each museum gets the same answer in every test: BAMPFA has one, OMCA none, and the
// rest are refused as throttled, which is never kept.
const mockLookAroundStill = jest.fn(async (lat: number, _lng: number, _width: number, _height: number) => {
  if (lat === 37.870804) return "file:///look-around/bampfa.jpg";
  if (lat === 37.798641) return null;
  throw Object.assign(new Error("Throttled"), { code: "ERR_LOOK_AROUND_THROTTLED" });
});
const mockOpenLookAround = jest.fn(async (_lat: number, _lng: number) => undefined);

jest.mock("expo-router", () => {
  const { mockStack } = jest.requireActual("@/components/stack-toolbar-mock");
  return {
    router: { push: (...args: unknown[]) => mockPush(...args) },
    useRouter: () => ({ push: mockPush }),
    useLocalSearchParams: () => mockParams,
    useNavigation: () => ({ setOptions: jest.fn() }),
    Stack: mockStack,
  };
});
jest.mock("expo-router/react-navigation", () => ({ useHeaderHeight: () => 116, useIsFocused: () => mockFocused }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: (url: string) => mockOpenBrowser(url) }));
jest.mock("expo-network", () => ({ useNetworkState: () => ({ isInternetReachable: !mockOffline }) }));
jest.mock("@/lib/venue/use-venue", () => ({
  useVenue: () => ({ fix: mockFix, status: mockVenueStatus, resolve: mockResolve }),
}));
jest.mock("expo-location", () => {
  const { createPermissionHook } = jest.requireActual("expo-modules-core");
  return {
    useForegroundPermissions: createPermissionHook({
      getMethod: async () => mockPermission,
      requestMethod: () => mockRequestPermission(),
    }),
  };
});
jest.mock("@/lib/venue/venue-db", () => ({
  regionAt: async () => mockHome,
  museumsInRegion: async (region: string) => mockCityMuseums[region] ?? [],
  museumsNear: async (origin: { lat: number; lng: number }, radiusM: number) => {
    const { rankCandidates } = jest.requireActual("@/lib/venue/resolve");
    return rankCandidates(mockNearby, origin, radiusM);
  },
  onVenueMetadataChange: () => () => {},
}));
jest.mock("@/lib/settings/use-measurement-units", () => ({
  useMeasurementUnits: () => ({ units: "imperial", failed: false }),
}));
jest.mock("@/lib/social/use-query-refresh", () => ({
  useQueryBatchRefresh: (query: unknown) => ({
    refreshing: false,
    refresh: ["wantToSee:mine", "wantToSee:museums"].includes(
      jest.requireActual("convex/server").getFunctionName(query),
    )
      ? mockSavedRefresh
      : mockRefresh,
  }),
}));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));
jest.mock("@/lib/ui/haptics");
jest.mock("../../../modules/look-around/src", () => ({
  ...jest.requireActual("../../../modules/look-around/src"),
  getLookAround: () => ({ snapshot: mockLookAroundStill, open: mockOpenLookAround }),
}));
jest.mock("@/lib/use-device-ready", () => ({ useDeviceReady: () => true }));
jest.mock("@/lib/account/owner-store", () => ({
  useLocalOwner: () => mockOwner,
  useServerScope: () => mockServerScope,
}));
jest.mock("@/lib/notifications/preferences", () => ({
  getNotificationPreferences: async () => ({ exhibitionReminders: mockExhibitionReminders }),
}));
jest.mock("@/lib/notifications/offer", () => ({
  ...jest.requireActual("@/lib/notifications/offer"),
  offerNotifications: jest.fn(),
}));
jest.mock("convex/react", () => ({
  useMutation: (mutation: unknown) => {
    const name = jest.requireActual("convex/server").getFunctionName(mutation);
    if (name === "wantToSee:set") return { withOptimisticUpdate: () => mockSetWantToSee };
    if (name === "wantToSee:setMuseum") return { withOptimisticUpdate: () => mockSetMuseum };
    return mockRequestRegion;
  },
  useQueries: (
    requests: Record<
      string,
      {
        query: unknown;
        args: { region?: string; museumId?: string; museumIds?: string[]; exhibitionIds?: string[]; venueId?: string };
      }
    >,
  ) => {
    const { getFunctionName } = jest.requireActual("convex/server");
    const { bayArea, cornwall, london } = jest.requireActual("./__fixtures__/catalog");
    return Object.fromEntries(
      Object.entries(requests).map(([key, { query, args }]) => {
        if (mockOffline) return [key, mockCached.get(key)];
        if (mockFailure) return [key, mockFailure];
        if (mockNewReadsPending && !mockCached.has(key)) return [key, undefined];
        const name = getFunctionName(query);
        if (args.exhibitionIds && args.exhibitionIds.length > 100) return [key, new Error("batch_too_large")];
        let data;
        if (name === "exhibitions:regions") {
          data = mockRegions;
        } else if (name === "wantToSee:mine") {
          data = mockSaved;
        } else if (name === "wantToSee:museums") {
          data = mockSavedMuseums;
        } else if (name === "wantToSee:friends") {
          data = mockFriendSaves;
        } else if (name === "museumPhotos:forVenue") {
          data = { photo: mockMuseumPhotos.get(args.venueId!) ?? null, checked: true };
        } else if (name === "exhibitions:inRegion") {
          data = args.region === "london" ? london : args.region === "country:GB" ? cornwall : bayArea;
        } else if (name === "exhibitions:discoverableMuseumIds") {
          if (args.museumIds!.length > 100) return [key, new Error("batch_too_large")];
          data =
            mockDiscoverable === undefined
              ? undefined
              : args.museumIds!.filter((id) => mockDiscoverable === null || mockDiscoverable?.has(id));
        } else if (name === "exhibitions:atMuseums") {
          if (args.museumIds!.length > 20) return [key, new Error("batch_too_large")];
          if (mockNeighborsPending) return [key, undefined];
          const museums = [...bayArea.museums, ...cornwall.museums, ...mockNeighborCatalog.museums];
          data = {
            museums: args.museumIds!.flatMap((id) => museums.filter((museum) => museum.museumId === id)),
            exhibitions: [...bayArea.exhibitions, ...cornwall.exhibitions, ...mockNeighborCatalog.exhibitions].filter(
              (show) => args.museumIds!.includes(show.museumId),
            ),
          };
        } else {
          const exhibitions = [
            ...bayArea.exhibitions,
            ...cornwall.exhibitions,
            ...mockNeighborCatalog.exhibitions,
          ].filter((show) =>
            args.museumId ? show.museumId === args.museumId : args.exhibitionIds?.includes(show.exhibitionId),
          );
          const museums = [...bayArea.museums, ...cornwall.museums, ...mockNeighborCatalog.museums].filter(
            (museum) =>
              museum.museumId === args.museumId || exhibitions.some((show) => show.museumId === museum.museumId),
          );
          data = { exhibitions, museums };
        }
        mockCached.set(key, data);
        return [key, data];
      }),
    );
  },
}));
// The city and heading menus draw their labels as triggers; the shared mock's Menu drops them.
jest.mock("@expo/ui/swift-ui", () => {
  const { View } = jest.requireActual("react-native");
  return {
    ...jest.requireActual("@/__mocks__/@expo/ui/swift-ui"),
    Menu: ({ label, children, modifiers }: MenuProps) => (
      <View accessibilityLabel={modifiers?.find((modifier) => modifier.$type === "accessibilityLabel")?.label}>
        {label}
        {children}
      </View>
    ),
  };
});

jest.mock("expo-maps", () => {
  const { View } = jest.requireActual("react-native");
  return {
    AppleMaps: {
      MapColorScheme: { LIGHT: "light" },
      View: ({
        cameraPosition: { coordinates },
        markers,
      }: {
        cameraPosition: { coordinates: { latitude: number; longitude: number } };
        markers: { id: string; title: string; coordinates: { latitude: number; longitude: number } }[];
      }) => (
        <View accessible accessibilityLabel={`Map around ${coordinates.latitude}, ${coordinates.longitude}`}>
          {markers.map((marker) => (
            <View
              key={marker.id}
              accessible
              accessibilityLabel={`${marker.title} pin at ${marker.coordinates.latitude}, ${marker.coordinates.longitude}`}
            />
          ))}
        </View>
      ),
    },
  };
});

const permission = (status: number) => ({ status: "", granted: status === 2, ios: { status } }) as never;
const orchard = bayArea.exhibitions.find((show) => show.exhibitionId === "orchard")!.viewingPeriods[0];
const tides = bayArea.exhibitions.find((show) => show.exhibitionId === "tides")!.viewingPeriods[0];
/** 9 AM on a fixture date, `back` days earlier, as a reminder names it. */
function reminderDay(date: string, back = 0, options: Intl.DateTimeFormatOptions = { weekday: "long" }) {
  const [year, month, day] = date.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { ...options, month: "short", day: "numeric" }).format(
    new Date(year, month - 1, day - back, 9),
  );
}

const card = (title: string) => screen.queryByRole("button", { name: new RegExp(`^${title}, .*(Museum|Tate)`) });
/** The shows on view, by title, in the order the screen lists them. */
const onViewOrder = () =>
  screen
    .getAllByRole("button", { name: /^(Tides of Memory|Fog Studies|Signal and Noise|Collection in Focus), / })
    .map((show) => String(show.props.accessibilityLabel).split(", ")[0]);
/** A native toolbar menu's title, which the mock draws as its first text. */
const menuTitle = (menu: ReturnType<typeof screen.getByRole>) => within(menu).getAllByText(/./)[0];
/** The city menu's location row, named by its title and then any subtitle. */
const locationRow = (title: string) => screen.getByRole("checkbox", { name: new RegExp(`^${title}( |$)`) });

/** Museums without shows, enough to fill many screens. By name, Gallery 99 comes last. */
const galleries = Array.from({ length: 112 }, (_, index): VenueRow => {
  const id = `gallery-${index + 1}`;
  return {
    id: id as VenueRow["id"],
    key: id,
    name: `Gallery ${String(index + 1).padStart(2, "0")}`,
    lat: 37.8,
    lng: -122.4,
    website: null,
    region: "sf-bay-area",
    city: "San Francisco",
  };
});

const neighborVenue = ({ museumId, name, city, lat, lng }: (typeof centralCalifornia.museums)[number]): VenueRow => ({
  id: museumId as VenueRow["id"],
  key: museumId,
  name,
  lat,
  lng,
  website: null,
  region: "country:US",
  city,
});

beforeEach(() => {
  jest.spyOn(Platform, "Version", "get").mockReturnValue("26.5");
  mockPush.mockClear();
  mockRefresh.mockClear();
  mockSavedRefresh.mockClear();
  mockOpenBrowser.mockClear();
  mockRequestRegion.mockClear();
  mockSetWantToSee.mockClear();
  mockSetMuseum.mockClear();
  jest.mocked(offerNotifications).mockClear();
  jest.mocked(playToggleHaptic).mockClear();
  mockSaved = [];
  mockSavedMuseums = [];
  mockFriendSaves = [];
  mockOwner = "device:test";
  mockServerScope = "device:test:0";
  mockExhibitionReminders = true;
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(0));
  mockParams = {};
  mockFix = undefined;
  mockOffline = false;
  mockFocused = true;
  AppState.currentState = "active";
  mockFailure = undefined;
  mockRegions = regions;
  mockHome = undefined;
  mockCityMuseums = {};
  mockNearby = [];
  mockNeighborsPending = false;
  mockNeighborCatalog = centralCalifornia;
  mockDiscoverable = null;
  mockVenueStatus = "resolved";
  mockPermission = { granted: true, canAskAgain: true };
  mockRequestPermission.mockClear();
  mockResolve.mockClear();
  mockCached = new Map();
  mockNewReadsPending = false;
  mockMuseumPhotos = new Map();
  mockOpenLookAround.mockClear();
  chooseCity(undefined);
});

afterEach(() => jest.restoreAllMocks());

describe("Explore", () => {
  // A city picked from the menu holds for the app session, so this picks the one the other tests open on.
  it("opens on the city nearest the phone, then the one picked from the city menu", async () => {
    mockFix = { lat: 50.21, lng: -5.48 };
    await render(<ExploreScreen />);
    expect(screen.getByLabelText("City, United Kingdom, My Location")).toBeOnTheScreen();
    expect(card("Harbour Drawings")).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole("checkbox", { name: "San Francisco Bay Area" }));

    expect(screen.getByLabelText("City, San Francisco Bay Area")).toBeOnTheScreen();
    expect(card("Tides of Memory")).toBeOnTheScreen();
    expect(card("Harbour Drawings")).toBeNull();
  });

  it("switches only the exhibitions row from its heading menu", async () => {
    await render(<ExploreScreen />);
    expect(card("Tides of Memory")).toBeOnTheScreen();
    expect(card("Fog Studies")).toBeOnTheScreen();
    expect(card("Orchard Light")).toBeNull();

    await fireEvent.press(screen.getByRole("checkbox", { name: "Opening soon" }));

    expect(screen.getByText("Opening soon")).toBeOnTheScreen();
    expect(card("Orchard Light")).toBeOnTheScreen();
    expect(card("The Returning Room")).toBeOnTheScreen();
    expect(card("Tides of Memory")).toBeNull();
    // The museums keep their content.
    expect(
      screen.getByRole("button", { name: "Oakland Museum of California, 1 exhibition, 1 ending soon" }),
    ).toBeOnTheScreen();
  });

  it("lists the museums nearest the phone first, with their distance", async () => {
    await render(<ExploreScreen />);
    expect(screen.getByRole("header", { name: "Museums" })).toBeOnTheScreen();

    mockFix = { lat: 37.870804, lng: -122.26634 };
    mockHome = "sf-bay-area";
    await render(<ExploreScreen />);

    expect(await screen.findByRole("header", { name: "Museums near you" })).toBeOnTheScreen();
    const museums = screen.getAllByRole("button", { name: / exhibitions?(,|$)/ });
    expect(museums[0]).toHaveAccessibleName(
      "Berkeley Art Museum and Pacific Film Archive, 10 ft · Berkeley, 2 exhibitions",
    );
    expect(museums[1]).toHaveAccessibleName(/^Oakland Museum of California, 5\.0 mi, 1 exhibition/);
  });

  it("lists every museum in the city, those without shows after those with them", async () => {
    mockCityMuseums = { "sf-bay-area": galleries };
    await render(<ExploreScreen />);

    const row = await screen.findByTestId("museum-row");
    const tiles = () => within(row).getAllByRole("button", { name: /^(?!Want to see )/ });
    await waitFor(() => expect(tiles()[3]).toHaveAccessibleName("Gallery 01, San Francisco"));
    expect(tiles()[2]).toHaveAccessibleName(/^San Francisco Museum of Modern Art, /);
    expect(screen.queryByText("No exhibitions listed")).toBeNull();

    // Jest has no layout: with no tile measured, a scrolled row draws its last tiles.
    await fireEvent(row, "layout", { nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 220 } } });
    await fireEvent(row, "contentSizeChange", 4300, 220);
    await fireEvent.scroll(row, {
      nativeEvent: {
        contentOffset: { x: 3900, y: 0 },
        contentSize: { width: 4300, height: 220 },
        layoutMeasurement: { width: 402, height: 220 },
      },
    });
    expect(await screen.findByRole("button", { name: /^Gallery 99,/ })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole("button", { name: "See all: Museums" }));
    expect(mockPush).toHaveBeenCalledWith("/museums");
  });

  // A row is as tall as the tallest card drawn, so cards of different heights would resize it as it scrolls.
  it("draws museums as tall with a location, exhibitions or both", async () => {
    mockCityMuseums = { "sf-bay-area": galleries };
    await render(<ExploreScreen />);

    const row = await screen.findByTestId("museum-row");
    await within(row).findByRole("button", { name: "Gallery 01, San Francisco" });
    const tile = (name: RegExp) => cardHeight(within(row).getByRole("button", { name }));
    const both = tile(/^San Francisco Museum of Modern Art, San Francisco, 3 exhibitions/);
    expect(tile(/^Oakland Museum of California, 1 exhibition/)).toBe(both);
    expect(tile(/^Gallery 01, San Francisco$/)).toBe(both);
  });

  it("draws shows as tall with friends as without once a friend wants to see one", async () => {
    mockOwner = "account:test";
    await render(<ExploreScreen />);
    const alone = cardHeight(card("Fog Studies")!);

    mockFriendSaves = [
      { exhibitionId: "tides", friend: { profileId: "maya", name: "Maya", avatar: "vermeer" }, savedAt: 2 },
    ];
    await screen.rerender(<ExploreScreen />);

    expect(cardHeight(card("Tides of Memory")!)).toBeGreaterThan(alone);
    expect(cardHeight(card("Fog Studies")!)).toBe(cardHeight(card("Tides of Memory")!));
  });

  it("keeps local candidates hidden until approved and removes a live opt-out", async () => {
    mockCityMuseums = {
      "sf-bay-area": [
        {
          id: "local" as VenueRow["id"],
          key: "local",
          name: "Local gallery",
          lat: 37.8,
          lng: -122.4,
          website: null,
          region: "sf-bay-area",
          city: "San Francisco",
        },
      ],
    };
    mockDiscoverable = undefined;
    await render(<ExploreScreen />);
    expect(screen.queryByRole("button", { name: "Local gallery, San Francisco" })).toBeNull();

    mockDiscoverable = new Set(["local"]);
    await screen.rerender(<ExploreScreen />);
    expect(await screen.findByRole("button", { name: "Local gallery, San Francisco" })).toBeOnTheScreen();

    mockDiscoverable = new Set();
    await screen.rerender(<ExploreScreen />);
    expect(screen.queryByRole("button", { name: "Local gallery, San Francisco" })).toBeNull();
  });

  it("opens the full list with the row's choice", async () => {
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("checkbox", { name: "Just opened" }));
    await fireEvent.press(screen.getByRole("button", { name: "See all: Just opened" }));

    expect(mockPush).toHaveBeenCalledWith({ pathname: "/exhibitions", params: { timing: "opened" } });
  });

  it("opens the map, Want to see and a show from the page", async () => {
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "Map" }));
    await fireEvent.press(screen.getByRole("button", { name: "Want to see" }));
    await fireEvent.press(card("Tides of Memory")!);

    expect(mockPush.mock.calls).toEqual([
      ["/explore-map"],
      ["/want-to-see"],
      [{ pathname: "/exhibition/[exhibitionId]", params: { exhibitionId: "tides" } }],
    ]);
  });

  // The bar has no room for an inline title beside the city chip, and a tab re-tap scrolls to the content's top.
  it("titles the page in its content, before and after the catalog loads", async () => {
    mockOffline = true;
    await render(<ExploreScreen />);
    expect(screen.getByRole("header", { name: "Explore" })).toBeOnTheScreen();
    expect(screen.getByText("You’re offline.")).toBeOnTheScreen();

    mockOffline = false;
    await render(<ExploreScreen />);
    expect(screen.getByRole("header", { name: "Explore" })).toBeOnTheScreen();
    expect(card("Tides of Memory")).toBeOnTheScreen();
  });

  it("snaps each shelf to the width of its own cards", async () => {
    await render(<ExploreScreen />);

    expect(screen.getByTestId("exhibition-shelf")).toHaveProp(
      "snapToInterval",
      shelfSnapProps(EXHIBITION_CARD_WIDTH).snapToInterval,
    );
    expect(await screen.findByTestId("museum-row")).toHaveProp(
      "snapToInterval",
      shelfSnapProps(MUSEUM_TILE_WIDTH).snapToInterval,
    );
  });

  it("explains an offline phone, a failed load and a catalog with no shows", async () => {
    mockOffline = true;
    await render(<ExploreScreen />);
    expect(screen.getByText("You’re offline.")).toBeOnTheScreen();

    mockOffline = false;
    mockFocused = true;
    AppState.currentState = "active";
    mockFailure = new Error("Network request failed");
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(mockRefresh).toHaveBeenCalled();

    mockFailure = undefined;
    mockRegions = [];
    await render(<ExploreScreen />);
    expect(screen.getByText("No exhibitions listed yet.")).toBeOnTheScreen();
  });

  it("names the museum destination when the catalog is unavailable", async () => {
    mockOffline = true;
    await render(<MuseumScreen museumId="tate" />);
    expect(screen.getByText("Connect to see this museum.")).toBeOnTheScreen();

    mockOffline = false;
    mockFailure = new Error("Network request failed");
    await render(<MuseumListScreen />);
    expect(screen.getByText("Couldn’t load museums.")).toBeOnTheScreen();
  });

  it("never asks the backend to read museum listings when a city opens", async () => {
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("checkbox", { name: "San Francisco Bay Area" }));

    expect(mockRequestRegion).not.toHaveBeenCalled();
  });

  it("keeps the loaded catalog visible when the connection drops", async () => {
    const view = await render(<ExploreScreen />);
    expect(card("Tides of Memory")).toBeOnTheScreen();
    mockOffline = true;
    await view.rerender(<ExploreScreen />);
    expect(card("Tides of Memory")).toBeOnTheScreen();
    expect(screen.queryByText("You’re offline.")).toBeNull();
  });

  it("opens the nearest city with shows when none are listed where the phone is, and says so", async () => {
    mockFix = { lat: 48.86, lng: 2.34 };
    mockHome = "paris";
    await render(<ExploreScreen />);

    expect(await screen.findByLabelText("City, United Kingdom, My Location")).toBeOnTheScreen();
    expect(screen.getByText("Nothing listed in Paris yet. Showing United Kingdom, 363 mi away.")).toBeOnTheScreen();
    expect(screen.getByRole("header", { name: "Museums" })).toBeOnTheScreen();
    expect(mockRequestRegion).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole("checkbox", { name: "San Francisco Bay Area" }));
    expect(screen.getByLabelText("City, San Francisco Bay Area")).toBeOnTheScreen();
    expect(screen.queryByText(/^Nothing listed in Paris/)).toBeNull();
  });

  it("follows the phone from the top of the city menu, naming its area and marking the chip, until a city is picked", async () => {
    mockFix = { lat: 37.870804, lng: -122.26634 };
    mockHome = "sf-bay-area";
    await render(<ExploreScreen />);
    expect(await screen.findByLabelText("City, San Francisco Bay Area, My Location")).toBeOnTheScreen();
    expect(locationRow("My Location")).toBeChecked();
    expect(locationRow("My Location")).toHaveAccessibleName("My Location San Francisco Bay Area");
    expect(screen.getByRole("checkbox", { name: "San Francisco Bay Area" })).not.toBeChecked();

    await fireEvent.press(screen.getByRole("checkbox", { name: "United Kingdom" }));
    expect(screen.getByLabelText("City, United Kingdom")).toBeOnTheScreen();
    expect(screen.getByRole("checkbox", { name: "United Kingdom" })).toBeChecked();
    expect(locationRow("My Location")).not.toBeChecked();

    await fireEvent.press(locationRow("My Location"));
    expect(screen.getByLabelText("City, San Francisco Bay Area, My Location")).toBeOnTheScreen();
    expect(locationRow("My Location")).toBeChecked();
  });

  it.each(["denied", "resolved"])("asks for location even when the museum status is %s", async (status) => {
    mockVenueStatus = status;
    mockPermission = { granted: false, canAskAgain: true };
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("checkbox", { name: "United Kingdom" }));
    const useMyLocation = locationRow("Use My Location");
    expect(useMyLocation).toHaveAccessibleName("Use My Location");

    await fireEvent.press(useMyLocation);

    expect(mockRequestPermission).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mockResolve).toHaveBeenCalledTimes(1));
    // The pick is cleared, so the city follows the fix the resolve brings.
    expect(screen.getByLabelText("City, San Francisco Bay Area")).toBeOnTheScreen();
  });

  it("follows the phone after location is enabled in Settings", async () => {
    const appState = jest.spyOn(AppState, "addEventListener");
    const openSettings = jest.spyOn(Linking, "openSettings").mockResolvedValue(undefined);
    mockVenueStatus = "denied";
    mockPermission = { granted: false, canAskAgain: false };
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("checkbox", { name: "United Kingdom" }));
    const useMyLocation = locationRow("Use My Location");
    expect(useMyLocation).toHaveAccessibleName("Use My Location Turn on in Settings");

    await fireEvent.press(useMyLocation);

    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(mockRequestPermission).not.toHaveBeenCalled();

    mockPermission = { granted: true, canAskAgain: true };
    mockVenueStatus = "resolved";
    mockFix = { lat: 37.870804, lng: -122.26634 };
    mockHome = "sf-bay-area";
    await act(async () => {
      for (const [event, listener] of appState.mock.calls) if (event === "change") listener("active");
    });
    // The venue store re-renders its readers when the fix arrives.
    await screen.rerender(<ExploreScreen />);
    expect(await screen.findByLabelText("City, San Francisco Bay Area, My Location")).toBeOnTheScreen();
    expect(locationRow("My Location")).toBeChecked();
  });

  it("keeps the chosen city when the location prompt is declined", async () => {
    mockPermission = { granted: false, canAskAgain: true };
    mockRequestPermission.mockResolvedValueOnce({ granted: false, canAskAgain: false });
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("checkbox", { name: "United Kingdom" }));
    await fireEvent.press(locationRow("Use My Location"));

    expect(screen.getByLabelText("City, United Kingdom")).toBeOnTheScreen();
    expect(locationRow("Use My Location")).toHaveAccessibleName("Use My Location Turn on in Settings");
    expect(mockResolve).not.toHaveBeenCalled();
  });

  it("keeps the chosen city when the person comes back from Settings with location still off", async () => {
    const appState = jest.spyOn(AppState, "addEventListener");
    jest.spyOn(Linking, "openSettings").mockResolvedValue(undefined);
    mockPermission = { granted: false, canAskAgain: false };
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("checkbox", { name: "United Kingdom" }));
    await fireEvent.press(locationRow("Use My Location"));
    expect(screen.getByLabelText("City, United Kingdom")).toBeOnTheScreen();

    await act(async () => {
      for (const [event, listener] of appState.mock.calls) if (event === "change") listener("active");
    });
    expect(screen.getByLabelText("City, United Kingdom")).toBeOnTheScreen();
    expect(locationRow("Use My Location")).toHaveAccessibleName("Use My Location Turn on in Settings");
    expect(mockResolve).not.toHaveBeenCalled();
  });

  it("keeps the chosen city when My Location can’t find the phone, and follows the phone on Retry", async () => {
    const showErrorToast = jest.spyOn(toast, "showErrorToast");
    mockFix = { lat: 37.870804, lng: -122.26634 };
    mockHome = "sf-bay-area";
    mockResolve.mockResolvedValueOnce({ failure: "unavailable" });
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("checkbox", { name: "United Kingdom" }));

    await fireEvent.press(locationRow("My Location"));
    await waitFor(() =>
      expect(showErrorToast).toHaveBeenCalledWith("Couldn’t find your location.", expect.any(Function)),
    );
    expect(screen.getByLabelText("City, United Kingdom")).toBeOnTheScreen();

    await act(async () => showErrorToast.mock.lastCall![1]!());
    expect(await screen.findByLabelText("City, San Francisco Bay Area, My Location")).toBeOnTheScreen();
  });

  it("keeps a city chosen while My Location is still finding the phone", async () => {
    mockFix = { lat: 37.870804, lng: -122.26634 };
    mockHome = "sf-bay-area";
    let locate!: (located: object) => void;
    mockResolve.mockImplementationOnce(() => new Promise<object>((resolve) => (locate = resolve)));
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("checkbox", { name: "United Kingdom" }));
    await fireEvent.press(locationRow("My Location"));
    expect(screen.getByLabelText("City, United Kingdom")).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole("checkbox", { name: "San Francisco Bay Area" }));
    await act(async () => locate({ fix: mockFix }));
    expect(screen.getByLabelText("City, San Francisco Bay Area")).toBeOnTheScreen();
    expect(locationRow("My Location")).not.toBeChecked();
  });

  it("follows the phone once the chosen city leaves the list, and stays there when it comes back", async () => {
    mockFix = { lat: 37.870804, lng: -122.26634 };
    mockHome = "sf-bay-area";
    const view = await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("checkbox", { name: "United Kingdom" }));
    expect(screen.getByLabelText("City, United Kingdom")).toBeOnTheScreen();

    mockRegions = regions.filter(({ region }) => region !== "country:GB");
    await view.rerender(<ExploreScreen />);
    expect(screen.getByLabelText("City, San Francisco Bay Area, My Location")).toBeOnTheScreen();

    mockRegions = regions;
    await view.rerender(<ExploreScreen />);
    expect(screen.getByLabelText("City, San Francisco Bay Area, My Location")).toBeOnTheScreen();
    expect(screen.getByRole("checkbox", { name: "United Kingdom" })).not.toBeChecked();
  });

  it.each(["17.7", "18.7"])("picks a city or follows the phone from a native city menu on iOS %s", async (version) => {
    jest.spyOn(Platform, "Version", "get").mockReturnValue(version);
    mockFix = { lat: 37.870804, lng: -122.26634 };
    mockHome = "sf-bay-area";
    await render(<ExploreScreen />);
    expect(menuTitle(await screen.findByLabelText("City, San Francisco Bay Area, My Location"))).toHaveTextContent(
      "San Francisco Bay Area",
    );
    const myLocation = screen.getByRole("button", { name: "My Location" });
    expect(myLocation).toBeSelected();
    expect(myLocation).toHaveProp("accessibilityHint", "San Francisco Bay Area");
    expect(screen.getByRole("button", { name: "San Francisco Bay Area" })).not.toBeSelected();

    await fireEvent.press(screen.getByRole("button", { name: "United Kingdom" }));
    expect(menuTitle(screen.getByLabelText("City, United Kingdom"))).toHaveTextContent("United Kingdom");
    expect(screen.getByRole("button", { name: "United Kingdom" })).toBeSelected();
    expect(screen.getByRole("button", { name: "My Location" })).not.toBeSelected();

    await fireEvent.press(screen.getByRole("button", { name: "My Location" }));
    expect(screen.getByLabelText("City, San Francisco Bay Area, My Location")).toBeOnTheScreen();
  });

  it.each(["17.7", "18.7"])("asks for location from the native city menu on iOS %s", async (version) => {
    jest.spyOn(Platform, "Version", "get").mockReturnValue(version);
    mockPermission = { granted: false, canAskAgain: false };
    const openSettings = jest.spyOn(Linking, "openSettings").mockResolvedValue(undefined);
    // React Native's Linking mock keeps its calls from earlier tests.
    openSettings.mockClear();
    await render(<ExploreScreen />);
    const useMyLocation = screen.getByRole("button", { name: "Use My Location" });
    expect(useMyLocation).toHaveProp("accessibilityHint", "Turn on in Settings");

    await fireEvent.press(useMyLocation);

    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it("opens on every show on view, not only those ending soon", async () => {
    await render(<ExploreScreen />);

    expect(screen.getByText("Open now")).toBeOnTheScreen();
    expect(card("Tides of Memory")).toBeOnTheScreen();
    expect(card("Signal and Noise")).toBeOnTheScreen();
    expect(card("Collection in Focus")).toBeOnTheScreen();
    expect(card("Orchard Light")).toBeNull();
  });

  it("opens a city with nothing open now on what opens next", async () => {
    mockRegions = [...regions, { region: "london", lat: 51.5, lng: -0.12 }];
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("checkbox", { name: "London" }));

    expect(screen.getByText("Opening soon")).toBeOnTheScreen();
    expect(card("River Rooms")).toBeOnTheScreen();
  });

  it("says when a timing lists no shows and offers the one that does", async () => {
    mockRegions = [...regions, { region: "london", lat: 51.5, lng: -0.12 }];
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("checkbox", { name: "London" }));
    await fireEvent.press(screen.getByRole("checkbox", { name: "Open now" }));

    expect(screen.getByRole("header", { name: "No exhibitions on view." })).toBeOnTheScreen();
    expect(card("River Rooms")).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: "See what’s opening soon" }));

    expect(card("River Rooms")).toBeOnTheScreen();
    expect(screen.queryByRole("header", { name: "No exhibitions on view." })).toBeNull();
  });

  it("leads with the shows nearest the phone across its own country, and with those closing soonest in a metro", async () => {
    mockFix = SF_MOMA;
    mockHome = "country:US";
    mockRegions = [...regions, { region: "country:US", ...SF_MOMA }];
    const nearestFirst = ["Fog Studies", "Signal and Noise", "Collection in Focus", "Tides of Memory"];
    await render(<ExploreScreen />);
    expect(await screen.findByLabelText("City, United States, My Location")).toBeOnTheScreen();
    expect(onViewOrder()).toEqual(nearestFirst);
    await render(<ExhibitionListScreen />);
    expect(await screen.findByRole("button", { name: /^Fog Studies, / })).toBeOnTheScreen();
    expect(onViewOrder()).toEqual(nearestFirst);

    mockHome = "sf-bay-area";
    await render(<ExploreScreen />);
    expect(await screen.findByLabelText("City, San Francisco Bay Area, My Location")).toBeOnTheScreen();
    expect(onViewOrder()).toEqual(["Tides of Memory", "Fog Studies", "Signal and Noise", "Collection in Focus"]);
  });

  it("adds the museums within 100 km of the phone from other regions to its own, all at once", async () => {
    mockFix = SAN_JOSE;
    mockHome = "sf-bay-area";
    mockNearby = centralCalifornia.museums.map(neighborVenue);
    mockNeighborsPending = true;
    await render(<ExploreScreen />);
    expect(await screen.findByRole("progressbar", { name: "Loading exhibitions…" })).toBeOnTheScreen();
    expect(card("Tides of Memory")).toBeNull();

    mockNeighborsPending = false;
    await screen.rerender(<ExploreScreen />);

    expect(await screen.findByLabelText("City, San Francisco Bay Area, My Location")).toBeOnTheScreen();
    expect(card("Coastlines")).toBeOnTheScreen();
    expect(card("Tides of Memory")).toBeOnTheScreen();
    expect(card("Valley Light")).toBeNull();
    const museums = screen.getAllByRole("button", { name: / exhibitions?(,|$)/ });
    expect(museums[0]).toHaveAccessibleName(
      "Santa Cruz Museum of Art & History, 25.9 mi · Santa Cruz, 1 exhibition, 1 ending soon",
    );
    expect(screen.queryByRole("button", { name: /^Crocker Art Museum/ })).toBeNull();

    await fireEvent.press(screen.getByRole("checkbox", { name: "United Kingdom" }));
    expect(card("Harbour Drawings")).toBeOnTheScreen();
    expect(card("Coastlines")).toBeNull();
  });

  it("keeps live removals and additions while a changed nearby lookup is pending", async () => {
    mockFix = SAN_JOSE;
    mockHome = "sf-bay-area";
    mockNearby = centralCalifornia.museums.map(neighborVenue);
    await render(<ExploreScreen />);
    expect(await screen.findByRole("button", { name: /^Coastlines, / })).toBeOnTheScreen();

    mockNeighborCatalog = {
      ...centralCalifornia,
      exhibitions: centralCalifornia.exhibitions.map((show) =>
        show.exhibitionId === "coast" ? { ...show, exhibitionId: "new-coast", title: "New Coastlines" } : show,
      ),
    };
    await screen.rerender(<ExploreScreen />);
    expect(card("Coastlines")).toBeNull();
    expect(card("New Coastlines")).toBeOnTheScreen();

    mockNeighborsPending = true;
    mockFix = { lat: 37.85, lng: -121.7 };
    await screen.rerender(<ExploreScreen />);
    expect(card("Tides of Memory")).toBeOnTheScreen();
    expect(card("Coastlines")).toBeNull();
    expect(card("New Coastlines")).toBeOnTheScreen();
    expect(card("Valley Light")).toBeNull();

    mockNeighborsPending = false;
    await screen.rerender(<ExploreScreen />);
    expect(card("Valley Light")).toBeOnTheScreen();
    expect(card("New Coastlines")).toBeNull();
  });
});

describe("Exhibitions list", () => {
  it("starts on the timing Explore passed and switches with its menu", async () => {
    mockParams = { timing: "upcoming" };
    await render(<ExhibitionListScreen />);
    expect(screen.getByRole("button", { name: /^Orchard Light, Opens/ })).toBeOnTheScreen();
    expect(screen.queryByRole("button", { name: /^Tides of Memory/ })).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: "Open now" }));

    expect(screen.getByRole("button", { name: /^Tides of Memory, Ends in 8 days/ })).toBeOnTheScreen();
    expect(screen.queryByRole("button", { name: /^Orchard Light/ })).toBeNull();
  });

  it("offers the timing with shows when the chosen one lists none", async () => {
    mockRegions = [...regions, { region: "london", lat: 51.5, lng: -0.12 }];
    mockParams = { timing: "opened" };
    await act(() => chooseCity("london"));
    await render(<ExhibitionListScreen />);

    expect(screen.getByRole("header", { name: "No exhibitions opened in the last 30 days." })).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "See what’s opening soon" }));

    expect(screen.getByRole("button", { name: /^River Rooms, Opens/ })).toBeOnTheScreen();
  });

  it("opens on every show on view without a timing from Explore", async () => {
    await render(<ExhibitionListScreen />);

    expect(screen.getByRole("button", { name: /^Tides of Memory, Ends in 8 days/ })).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: /^Collection in Focus/ })).toBeOnTheScreen();
    expect(screen.queryByRole("button", { name: /^Orchard Light/ })).toBeNull();
  });
});

describe("long See all lists", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("draws only the museums within a few screens", async () => {
    mockCityMuseums = { "sf-bay-area": galleries };
    await render(<MuseumListScreen />);
    await screen.findByRole("button", { name: /^Gallery 01,/ });

    await settleList(screen.root!, { width: 402, height: 760 }, () => 92);

    expect(screen.getAllByRole("button", { name: /^Gallery / }).length).toBeLessThan(40);
  });

  it("draws only the exhibitions within a few screens", async () => {
    const shows = galleries.map(({ id, name }) => ({ ...bayArea.exhibitions[0], exhibitionId: id, title: name }));
    jest.replaceProperty(bayArea, "exhibitions", shows);
    await render(<ExhibitionListScreen />);

    await settleList(screen.root!, { width: 402, height: 760 }, () => 112);

    expect(screen.getAllByRole("button", { name: /^Gallery / }).length).toBeLessThan(40);
  });
});

describe("Exhibition", () => {
  it("resolves a nonlocal detail and keeps it visible through location and city changes", async () => {
    const view = await render(<ExhibitionScreen exhibitionId="harbour" />);
    expect(screen.getByRole("header", { name: "Harbour Drawings" })).toBeOnTheScreen();
    mockFix = { lat: 37.78, lng: -122.4 };
    await act(() => chooseCity("sf-bay-area"));
    await view.rerender(<ExhibitionScreen exhibitionId="harbour" />);
    expect(screen.getByRole("header", { name: "Harbour Drawings" })).toBeOnTheScreen();
    mockOffline = true;
    await view.rerender(<ExhibitionScreen exhibitionId="harbour" />);
    expect(screen.getByRole("header", { name: "Harbour Drawings" })).toBeOnTheScreen();
  });

  it("still opens a show that has closed, saying when it closed", async () => {
    await render(<ExhibitionScreen exhibitionId="ended" />);
    expect(screen.getByRole("header", { name: "Last Light" })).toBeOnTheScreen();
    expect(screen.getByText(/^Closed [A-Z][a-z]{2} \d{1,2}$/)).toBeOnTheScreen();
  });

  it("gives the dates the museum lists and opens its page for the show", async () => {
    await render(<ExhibitionScreen exhibitionId="collection" />);
    expect(screen.getByRole("header", { name: "Collection in Focus" })).toBeOnTheScreen();
    expect(screen.getByText(/^Through [A-Z][a-z]{2} \d{1,2}, \d{4}$/)).toBeOnTheScreen();

    expect(screen.queryByText(/^Image from/)).toBeNull();

    await fireEvent.press(screen.getByRole("link", { name: "Details on sfmoma.org" }));

    expect(mockOpenBrowser).toHaveBeenCalledWith("https://www.sfmoma.org/exhibitions/collection");
  });

  it("credits a show's image to the page it came from and opens that page from the image", async () => {
    await render(<ExhibitionScreen exhibitionId="signal" />);

    await fireEvent.press(screen.getByRole("link", { name: "Image from sfmoma.org" }));

    expect(mockOpenBrowser).toHaveBeenCalledWith("https://www.sfmoma.org/exhibitions/signal");
  });

  it("describes the show when its pages did", async () => {
    await render(<ExhibitionScreen exhibitionId="signal" />);

    expect(screen.getByRole("header", { name: "About this exhibition" })).toBeOnTheScreen();
    expect(screen.getByText("Paintings and video that turn radio static into images.")).toBeOnTheScreen();
  });
});

describe("museum pictures", () => {
  const commonsPhoto = (file: string, credit: { author?: string; license?: string } = {}) => ({
    imageUrl: `https://commons.wikimedia.org/wiki/Special:FilePath/${file}?width=1280`,
    pageUrl: `https://commons.wikimedia.org/wiki/File:${file}`,
    ...credit,
  });

  it("shows a museum's Commons photo, else a Look Around still, else a show's artwork, else a placeholder", async () => {
    mockCityMuseums = {
      "sf-bay-area": [
        {
          id: "letterform" as VenueRow["id"],
          key: "letterform",
          name: "Letterform Archive",
          lat: 37.7701,
          lng: -122.3919,
          website: null,
          region: "sf-bay-area",
          city: "San Francisco",
        },
      ],
    };
    mockMuseumPhotos.set("letterform", commonsPhoto("Letterform_Archive.jpg"));
    await render(<ExploreScreen />);
    const row = await screen.findByTestId("museum-row");

    expect(await within(row).findByLabelText("Photo of Letterform Archive")).toHaveProp("source", [
      { uri: "https://commons.wikimedia.org/wiki/Special:FilePath/Letterform_Archive.jpg?width=960" },
    ]);
    // Apple's Maps logo is drawn into the still's lower-left corner, so crops keep that corner.
    expect(
      await within(row).findByLabelText("Look Around view of Berkeley Art Museum and Pacific Film Archive"),
    ).toHaveProp("contentPosition", { left: 0, bottom: 0 });
    expect(within(row).getByLabelText("Signal and Noise")).toBeOnTheScreen();
    expect(within(row).queryByLabelText(/^(Photo|Look Around view) of Oakland Museum of California$/)).toBeNull();
    expect(mockLookAroundStill).not.toHaveBeenCalledWith(37.7701, -122.3919, expect.any(Number), expect.any(Number));
    // Cards fit a double-size still, which shows Apple's fixed-size logo at half the size.
    expect(mockLookAroundStill).toHaveBeenCalledWith(37.870804, -122.26634, 800, 500);
  });

  it("gives list rows smaller Commons files and stills that keep Apple's logo legible", async () => {
    mockMuseumPhotos.set("sfmoma", commonsPhoto("SFMOMA.jpg"));
    await render(<MuseumListScreen />);

    expect(await screen.findByLabelText("Photo of San Francisco Museum of Modern Art")).toHaveProp("source", [
      { uri: "https://commons.wikimedia.org/wiki/Special:FilePath/SFMOMA.jpg?width=330" },
    ]);
    expect(
      await screen.findByLabelText("Look Around view of Berkeley Art Museum and Pacific Film Archive"),
    ).toBeOnTheScreen();
    expect(mockLookAroundStill).toHaveBeenCalledWith(37.870804, -122.26634, 400, 250);
  });

  it("credits a tile's Commons photo along its edge once the photo loads", async () => {
    mockMuseumPhotos.set("omca", commonsPhoto("OMCA.jpg", { author: "Jane Doe", license: "CC BY-SA 4.0" }));
    await render(<ExploreScreen />);
    const row = await screen.findByTestId("museum-row");
    const photo = await within(row).findByLabelText("Photo of Oakland Museum of California");
    expect(within(row).queryByText("Jane Doe · CC BY-SA 4.0")).toBeNull();

    await fireEvent(photo, "load", { nativeEvent: { source: { width: 1280, height: 853 } } });

    expect(within(row).getByText("Jane Doe · CC BY-SA 4.0")).toBeOnTheScreen();
  });

  it("leaves a show's artwork uncredited on its card and its museum's tile, which name the museum it came from", async () => {
    await render(<ExploreScreen />);
    // Signal and Noise's card, and SFMOMA's tile, which shows the show's artwork without a photo or Look Around still.
    await waitFor(() => expect(screen.getAllByLabelText("Signal and Noise")).toHaveLength(2));

    for (const artwork of screen.getAllByLabelText("Signal and Noise")) {
      await fireEvent(artwork, "load", { nativeEvent: { source: { width: 1200, height: 800 } } });
    }

    expect(screen.queryByText(/sfmoma\.org/)).toBeNull();
  });

  it("leaves list thumbnails uncredited", async () => {
    mockMuseumPhotos.set("omca", commonsPhoto("OMCA.jpg", { author: "Jane Doe", license: "CC BY-SA 4.0" }));
    await render(<MuseumListScreen />);

    await fireEvent(await screen.findByLabelText("Photo of Oakland Museum of California"), "load", {
      nativeEvent: { source: { width: 330, height: 220 } },
    });

    expect(screen.queryByText("Jane Doe · CC BY-SA 4.0")).toBeNull();
  });

  it("credits the museum's photo on its page and opens the photo's Commons page", async () => {
    mockMuseumPhotos.set("omca", commonsPhoto("OMCA.jpg", { author: "Jane Doe", license: "CC BY-SA 4.0" }));
    await render(<MuseumScreen museumId="omca" />);

    await fireEvent.press(await screen.findByRole("link", { name: "Photo: Jane Doe · CC BY-SA 4.0" }));

    expect(mockOpenBrowser).toHaveBeenCalledWith("https://commons.wikimedia.org/wiki/File:OMCA.jpg");
  });

  it("heads a museum page without a photo with its Look Around still, which opens Look Around", async () => {
    await render(<MuseumScreen museumId="bampfa" />);

    expect(
      await screen.findByLabelText("Look Around view of Berkeley Art Museum and Pacific Film Archive"),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Look Around · Apple Maps" }));

    expect(mockOpenLookAround).toHaveBeenCalledWith(37.870804, -122.26634);
  });

  it("says a museum lists no exhibitions yet", async () => {
    mockNeighborCatalog = {
      museums: [{ museumId: "quiet", name: "Quiet Gallery", city: "Berkeley", lat: 37.87, lng: -122.27 }],
      exhibitions: [],
    };
    await render(<MuseumScreen museumId="quiet" />);

    expect(screen.getByRole("header", { name: "Exhibitions" })).toBeOnTheScreen();
    expect(screen.getByRole("header", { name: "No exhibitions listed yet." })).toBeOnTheScreen();
  });

  it("leaves a show's artwork in its row instead of heading the museum page with it", async () => {
    await render(<MuseumScreen museumId="sfmoma" />);

    expect(await screen.findByRole("button", { name: /^Signal and Noise/ })).toBeOnTheScreen();
    expect(screen.queryByText(/^Photo: |^Look Around · /)).toBeNull();
    expect(screen.queryByLabelText("Loading photo")).toBeNull();
  });
});

describe("location map", () => {
  it("lets a visitor find the exhibition's museum under Location and get directions", async () => {
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    await render(<ExhibitionScreen exhibitionId="signal" />);
    expect(screen.getByRole("header", { name: "Location" })).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "Map of San Francisco Museum of Modern Art" })).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Directions" }));
    expect(open).toHaveBeenCalledWith(
      "https://maps.apple.com/?daddr=37.785718,-122.401051&q=San%20Francisco%20Museum%20of%20Modern%20Art",
    );
    open.mockRestore();
  });

  it("maps the museum under Location on its page, opening it in Maps on a tap", async () => {
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    await render(<MuseumScreen museumId="sfmoma" />);

    expect(screen.getByRole("header", { name: "Location" })).toBeOnTheScreen();
    expect(screen.getByLabelText("Map around 37.785718, -122.401051")).toBeOnTheScreen();
    expect(screen.getByLabelText("San Francisco Museum of Modern Art pin at 37.785718, -122.401051")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Map of San Francisco Museum of Modern Art" }));

    expect(open).toHaveBeenCalledWith(
      "https://maps.apple.com/?ll=37.785718,-122.401051&q=San%20Francisco%20Museum%20of%20Modern%20Art",
    );
    open.mockRestore();
  });

  it("maps a show's museum under its details, with the museum's distance once the phone has a fix", async () => {
    const view = await render(<ExhibitionScreen exhibitionId="collection" />);

    expect(screen.getByLabelText("Map around 37.785718, -122.401051")).toBeOnTheScreen();
    expect(screen.getByLabelText("San Francisco Museum of Modern Art pin at 37.785718, -122.401051")).toBeOnTheScreen();
    expect(screen.queryByText(/ away$/)).toBeNull();

    mockFix = { lat: 37.78, lng: -122.4 };
    await view.rerender(<ExhibitionScreen exhibitionId="collection" />);

    expect(screen.getByText("San Francisco Museum of Modern Art · 2110 ft away")).toBeOnTheScreen();
  });
});

it("opens a museum outside the browsing city and keeps its shows through location changes", async () => {
  const view = await render(<MuseumScreen museumId="tate" />);
  expect(screen.getByRole("header", { name: "Tate St Ives" })).toBeOnTheScreen();
  mockFix = { lat: 37.78, lng: -122.4 };
  await view.rerender(<MuseumScreen museumId="tate" />);
  expect(screen.getByRole("header", { name: "Tate St Ives" })).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: /^Harbour Drawings/ })).toBeOnTheScreen();
});

describe("Want to see", () => {
  it("disables saving during the guest merge and resumes once the account is ready", async () => {
    mockSaved = ["tides"];
    const view = await render(<ExploreScreen />);
    expect(screen.getByRole("button", { name: "Remove Tides of Memory from Want to see" })).toBeEnabled();

    mockServerScope = undefined;
    await view.rerender(<ExploreScreen />);
    const saving = screen.getByRole("button", { name: "Want to see Tides of Memory" });
    expect(saving).toBeDisabled();
    await fireEvent.press(saving);
    expect(mockSetWantToSee).not.toHaveBeenCalled();
    await view.rerender(<ExhibitionScreen exhibitionId="tides" />);
    expect(screen.getByRole("button", { name: "Want to see" })).toBeDisabled();
    await view.rerender(<WantToSeeScreen />);
    expect(screen.getByRole("progressbar", { name: "Loading exhibitions…" })).toBeOnTheScreen();
    expect(screen.queryByText("No exhibitions in Want to see yet.")).toBeNull();

    mockOwner = "account:test";
    mockServerScope = "account:test:1";
    await view.rerender(<WantToSeeScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "Remove Tides of Memory from Want to see" }));
    expect(mockSetWantToSee).toHaveBeenCalledWith({ exhibitionId: "tides", saved: false });
  });

  it("disables save controls until their saved state is known", async () => {
    mockSaved = undefined;
    const view = await render(<ExploreScreen />);
    expect(screen.getByRole("button", { name: "Want to see Tides of Memory" })).toBeDisabled();
    await view.rerender(<ExhibitionScreen exhibitionId="tides" />);
    expect(screen.getByRole("button", { name: "Want to see" })).toBeDisabled();
    expect(mockSetWantToSee).not.toHaveBeenCalled();
  });

  it("waits for saved IDs before showing an empty list", async () => {
    mockSaved = undefined;
    const view = await render(<WantToSeeScreen />);
    expect(screen.getByRole("progressbar", { name: "Loading exhibitions…" })).toBeOnTheScreen();
    expect(screen.queryByText("No exhibitions in Want to see yet.")).toBeNull();

    mockSaved = ["collection"];
    await view.rerender(<WantToSeeScreen />);
    expect(screen.getByRole("button", { name: /^Collection in Focus, Until/ })).toBeOnTheScreen();
  });

  it("offers a retry for a failed saved-list query", async () => {
    mockSaved = new Error("Saved list failed");
    const view = await render(<WantToSeeScreen />);
    expect(screen.getByText("Couldn’t load exhibitions.")).toBeOnTheScreen();
    expect(screen.queryByText("No exhibitions in Want to see yet.")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(mockSavedRefresh).toHaveBeenCalledTimes(1);
    expect(mockRefresh).not.toHaveBeenCalled();

    mockSaved = [];
    await view.rerender(<WantToSeeScreen />);
    expect(screen.getByText("No exhibitions in Want to see yet.")).toBeOnTheScreen();
  });

  it("shows the offline state when saved IDs cannot load", async () => {
    mockOffline = true;
    await render(<WantToSeeScreen />);
    expect(screen.getByText("You’re offline.")).toBeOnTheScreen();
    expect(screen.queryByText("No exhibitions in Want to see yet.")).toBeNull();
  });

  it("shows saved exhibitions beyond the backend's per-query limit", async () => {
    mockSaved = [...Array.from({ length: 100 }, (_, index) => `removed-${index}`), "harbour"];
    await render(<WantToSeeScreen />);
    expect(screen.getByRole("button", { name: /^Harbour Drawings, Ends/ })).toBeOnTheScreen();
  });

  it("keeps saved shows from multiple cities after changing the browse city", async () => {
    mockSaved = ["tides", "harbour"];
    await render(<WantToSeeScreen />);
    expect(screen.getByRole("button", { name: /^Tides of Memory, Ends/ })).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: /^Harbour Drawings, Ends/ })).toBeOnTheScreen();
    await act(() => chooseCity("country:GB"));
    expect(screen.getByRole("button", { name: /^Tides of Memory, Ends/ })).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: /^Harbour Drawings, Ends/ })).toBeOnTheScreen();
  });

  it("keeps closed shows under their own heading after the rest", async () => {
    mockSaved = ["ended", "tides"];
    await render(<WantToSeeScreen />);
    expect(screen.getByRole("header", { name: "Closed" })).toBeOnTheScreen();
    const rows = screen.getAllByRole("button", { name: /^(Tides of Memory|Last Light), / });
    expect(rows[0]).toHaveAccessibleName(/^Tides of Memory, Ends/);
    expect(rows[1]).toHaveAccessibleName(/^Last Light, Closed [A-Z][a-z]{2} \d{1,2}, Oakland Museum of California$/);
    expect(screen.getByRole("button", { name: "Remove Last Light from Want to see" })).toBeOnTheScreen();
  });

  it("lists saved shows until they are removed", async () => {
    const view = await render(<WantToSeeScreen />);
    expect(screen.getByText("No exhibitions in Want to see yet.")).toBeOnTheScreen();

    mockSaved = ["collection"];
    await view.rerender(<WantToSeeScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "Remove Collection in Focus from Want to see" }));
    expect(mockSetWantToSee).toHaveBeenCalledWith({ exhibitionId: "collection", saved: false });

    mockSaved = [];
    await view.rerender(<WantToSeeScreen />);
    expect(screen.getByText("No exhibitions in Want to see yet.")).toBeOnTheScreen();
  });

  it("keeps the remaining saved shows and museums on screen after a removal", async () => {
    mockSaved = ["tides", "collection"];
    mockSavedMuseums = ["sfmoma", "omca"];
    const view = await render(<WantToSeeScreen />);
    expect(screen.getByRole("button", { name: /^Collection in Focus, / })).toBeOnTheScreen();

    mockNewReadsPending = true;
    mockSaved = ["tides"];
    await view.rerender(<WantToSeeScreen />);
    expect(screen.getByRole("button", { name: /^Tides of Memory, / })).toBeOnTheScreen();
    expect(screen.queryByRole("button", { name: /^Collection in Focus, / })).toBeNull();
    expect(screen.queryByRole("progressbar", { name: "Loading exhibitions…" })).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: "Museums" }));
    mockSavedMuseums = ["omca"];
    await view.rerender(<WantToSeeScreen />);
    expect(screen.getByRole("button", { name: /^Oakland Museum of California/ })).toBeOnTheScreen();
    expect(screen.queryByRole("button", { name: /^San Francisco Museum of Modern Art/ })).toBeNull();
    expect(screen.queryByRole("progressbar", { name: "Loading museums…" })).toBeNull();
  });

  it("says when a saved show's first reminder comes", async () => {
    jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(2));
    const showToast = jest.spyOn(toast, "showToast");
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "Want to see Tides of Memory" }));
    await waitFor(() =>
      expect(showToast).toHaveBeenLastCalledWith(
        `Added to Want to see. You’ll get a reminder ${reminderDay(tides.endDate, 7)}, a week before it closes.`,
      ),
    );

    await fireEvent.press(screen.getByRole("checkbox", { name: "Opening soon" }));
    await fireEvent.press(screen.getByRole("button", { name: "Want to see Orchard Light" }));
    await waitFor(() =>
      expect(showToast).toHaveBeenLastCalledWith(
        `Added to Want to see. You’ll get a reminder ${reminderDay(orchard.startDate!)}, when it opens.`,
      ),
    );
    expect(offerNotifications).not.toHaveBeenCalled();
  });

  it("waits for the save to succeed before promising a reminder", async () => {
    jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(2));
    let finish!: (value: null) => void;
    mockSetWantToSee.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const showToast = jest.spyOn(toast, "showToast");
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "Want to see Tides of Memory" }));
    await act(async () => {});
    expect(showToast).not.toHaveBeenCalled();

    await act(() => finish(null));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/^Added to Want to see\./)));
  });

  it.each([0, 2])("keeps a failed save's retry instead of confirming it with permission %s", async (status) => {
    jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(status));
    mockSetWantToSee.mockRejectedValueOnce(new Error("Save failed"));
    const showToast = jest.spyOn(toast, "showToast");
    const showErrorToast = jest.spyOn(toast, "showErrorToast");
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "Want to see Tides of Memory" }));
    await act(async () => {});

    expect(showErrorToast).toHaveBeenCalledWith("Couldn’t update Want to see.", expect.any(Function));
    expect(showToast).not.toHaveBeenCalled();
    expect(offerNotifications).not.toHaveBeenCalled();
    await act(() => showErrorToast.mock.lastCall![1]!());
    expect(mockSetWantToSee).toHaveBeenCalledTimes(2);
  });

  it.each([0, 1, 2])("respects the reminder opt-out with system permission %s", async (status) => {
    jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(status));
    mockExhibitionReminders = false;
    const showToast = jest.spyOn(toast, "showToast");
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "Want to see Tides of Memory" }));
    expect(mockSetWantToSee).toHaveBeenLastCalledWith({ exhibitionId: "tides", saved: true });
    await act(async () => {});
    expect(showToast).not.toHaveBeenCalled();
    expect(offerNotifications).not.toHaveBeenCalled();
  });

  it("points a save to Settings when notifications are off", async () => {
    jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue(permission(1));
    const openSettings = jest.spyOn(Linking, "openSettings").mockResolvedValue();
    const showToast = jest.spyOn(toast, "showToast");
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "Want to see Tides of Memory" }));
    await waitFor(() =>
      expect(showToast).toHaveBeenLastCalledWith(
        "Added to Want to see. Turn on notifications to get reminders.",
        expect.anything(),
      ),
    );
    showToast.mock.lastCall![1]!.onPress();
    expect(openSettings).toHaveBeenCalled();
  });

  it("saves any show from its card, offering notifications for its reminders", async () => {
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("checkbox", { name: "Opening soon" }));
    await fireEvent.press(screen.getByRole("button", { name: "Want to see Orchard Light" }));
    expect(mockSetWantToSee).toHaveBeenLastCalledWith({ exhibitionId: "orchard", saved: true });
    expect(offerNotifications).toHaveBeenCalledTimes(1);
    expect(offerNotifications).toHaveBeenCalledWith("exhibitionReminders");
    expect(screen.queryByRole("button", { name: /^Remind me/ })).toBeNull();
  });

  it("saves a museum from its tile, its list row and its page once its saved state is known", async () => {
    mockSavedMuseums = undefined;
    const view = await render(<ExploreScreen />);
    expect(screen.getByRole("button", { name: "Want to see Oakland Museum of California" })).toBeDisabled();

    mockSavedMuseums = [];
    await view.rerender(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "Want to see Oakland Museum of California" }));
    expect(mockSetMuseum).toHaveBeenLastCalledWith({ museumId: "omca", saved: true });

    await view.rerender(<MuseumListScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "Want to see San Francisco Museum of Modern Art" }));
    expect(mockSetMuseum).toHaveBeenLastCalledWith({ museumId: "sfmoma", saved: true });

    await view.rerender(<MuseumScreen museumId="bampfa" />);
    await fireEvent.press(screen.getByRole("button", { name: "Want to see" }));
    expect(mockSetMuseum).toHaveBeenLastCalledWith({ museumId: "bampfa", saved: true });

    mockSavedMuseums = ["bampfa"];
    await view.rerender(<MuseumScreen museumId="bampfa" />);
    // "Saved" means a collected artwork elsewhere, so the list keeps its own name once the museum is on it.
    expect(screen.getByText("Want to see")).toBeOnTheScreen();
    expect(screen.queryByText("Saved")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Remove from Want to see" }));
    expect(mockSetMuseum).toHaveBeenLastCalledWith({ museumId: "bampfa", saved: false });
    expect(mockSetWantToSee).not.toHaveBeenCalled();
  });

  it("offers a retry when saving a museum fails", async () => {
    mockSetMuseum.mockRejectedValueOnce(new Error("Save failed"));
    const showErrorToast = jest.spyOn(toast, "showErrorToast");
    await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "Want to see Oakland Museum of California" }));
    await act(async () => {});

    expect(showErrorToast).toHaveBeenCalledWith("Couldn’t update Want to see.", expect.any(Function));
    await act(() => showErrorToast.mock.lastCall![1]!());
    expect(mockSetMuseum).toHaveBeenCalledTimes(2);
    expect(mockSetMuseum).toHaveBeenLastCalledWith({ museumId: "omca", saved: true });
  });

  it("leaves a later choice alone when a failed save's Retry comes after it", async () => {
    mockSetWantToSee.mockRejectedValueOnce(new Error("Save failed"));
    mockSetMuseum.mockRejectedValueOnce(new Error("Save failed"));
    const showErrorToast = jest.spyOn(toast, "showErrorToast");
    const view = await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "Want to see Tides of Memory" }));
    await act(async () => {});
    const [, retryShow] = showErrorToast.mock.lastCall!;
    await fireEvent.press(screen.getByRole("button", { name: "Want to see Oakland Museum of California" }));
    await act(async () => {});
    const [, retryMuseum] = showErrorToast.mock.lastCall!;

    await fireEvent.press(screen.getByRole("button", { name: "Want to see Tides of Memory" }));
    await fireEvent.press(screen.getByRole("button", { name: "Want to see Oakland Museum of California" }));
    mockSaved = ["tides"];
    mockSavedMuseums = ["omca"];
    await view.rerender(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "Remove Tides of Memory from Want to see" }));
    await fireEvent.press(screen.getByRole("button", { name: "Remove Oakland Museum of California from Want to see" }));

    await act(async () => {
      retryShow!();
      retryMuseum!();
    });
    expect(mockSetWantToSee).toHaveBeenCalledTimes(3);
    expect(mockSetWantToSee).toHaveBeenLastCalledWith({ exhibitionId: "tides", saved: false });
    expect(mockSetMuseum).toHaveBeenCalledTimes(3);
    expect(mockSetMuseum).toHaveBeenLastCalledWith({ museumId: "omca", saved: false });
  });

  it("answers a save with a turn-on haptic and a removal with a turn-off one", async () => {
    mockSaved = ["tides"];
    const view = await render(<ExploreScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "Remove Tides of Memory from Want to see" }));
    expect(playToggleHaptic).toHaveBeenLastCalledWith(false);

    await view.rerender(<MuseumScreen museumId="bampfa" />);
    await fireEvent.press(screen.getByRole("button", { name: "Want to see" }));
    expect(playToggleHaptic).toHaveBeenLastCalledWith(true);
    expect(playToggleHaptic).toHaveBeenCalledTimes(2);
  });

  it("keeps saved museums on their own tab, most recently saved first", async () => {
    mockSaved = ["tides"];
    mockSavedMuseums = ["tate", "bampfa"];
    const view = await render(<WantToSeeScreen />);
    const tabs = ["Exhibitions", "Museums"].map((name) => screen.getByRole("button", { name }));
    expect(tabs[0]).toBeSelected();
    expect(screen.getByRole("button", { name: /^Tides of Memory, Ends/ })).toBeOnTheScreen();
    expect(screen.queryByRole("button", { name: /^Tate St Ives, / })).toBeNull();

    await fireEvent.press(tabs[1]);

    expect(screen.getByRole("button", { name: "Museums" })).toBeSelected();
    expect(screen.queryByRole("button", { name: /^Tides of Memory, / })).toBeNull();
    const rows = screen.getAllByRole("button", { name: /^(Tate St Ives|Berkeley .*), / });
    expect(rows.map((row) => row.props.accessibilityLabel)).toEqual([
      expect.stringMatching(/^Tate St Ives, St Ives, 1 exhibition/),
      "Berkeley Art Museum and Pacific Film Archive, Berkeley, 2 exhibitions",
    ]);
    await fireEvent.press(screen.getByRole("button", { name: "Remove Tate St Ives from Want to see" }));
    expect(mockSetMuseum).toHaveBeenCalledWith({ museumId: "tate", saved: false });

    mockSavedMuseums = [];
    await view.rerender(<WantToSeeScreen />);
    expect(screen.getByText("No museums in Want to see yet.")).toBeOnTheScreen();
    expect(screen.getByText("Tap the bookmark on a museum to add it here.")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "Exhibitions" })).toBeOnTheScreen();
  });

  it("keeps the tabs while one tab's saved list is loading or failed", async () => {
    mockSavedMuseums = new Error("Saved museums failed");
    await render(<WantToSeeScreen />);
    expect(screen.getByText("No exhibitions in Want to see yet.")).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole("button", { name: "Museums" }));

    expect(screen.getByText("Couldn’t load museums.")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(mockSavedRefresh).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Exhibitions" })).toBeOnTheScreen();
  });

  it("loads saved museums beyond the backend's per-query limit", async () => {
    mockSavedMuseums = [...Array.from({ length: 20 }, (_, index) => `removed-${index}`), "tate"];
    await render(<WantToSeeScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "Museums" }));
    expect(screen.getByRole("button", { name: /^Tate St Ives, / })).toBeOnTheScreen();
  });

  it("explains an empty friends list after the last exhibition is removed", async () => {
    mockOwner = "account:test";
    mockFriendSaves = [
      { exhibitionId: "tides", friend: { profileId: "maya", name: "Maya", avatar: "vermeer" }, savedAt: 2 },
    ];
    const view = await render(<FriendPicksScreen />);
    expect(screen.getByText("Tides of Memory")).toBeOnTheScreen();
    mockFriendSaves = [];
    await view.rerender(<FriendPicksScreen />);
    expect(screen.getByRole("header", { name: "No picks from friends yet." })).toBeOnTheScreen();
  });

  it("shows which friends want to see a show once signed in", async () => {
    mockFriendSaves = [
      { exhibitionId: "tides", friend: { profileId: "maya", name: "Maya", avatar: "vermeer" }, savedAt: 2 },
      { exhibitionId: "tides", friend: { profileId: "sam", name: "Sam", avatar: "vermeer" }, savedAt: 1 },
    ];
    await render(<ExploreScreen />);
    expect(screen.queryByRole("header", { name: "Friends want to see" })).toBeNull();

    mockOwner = "account:test";
    await render(<ExploreScreen />);
    expect(screen.getByRole("header", { name: "Friends want to see" })).toBeOnTheScreen();
    expect(card("Tides of Memory")).toHaveAccessibleName(/Maya and Sam want to see it$/);
  });
});
