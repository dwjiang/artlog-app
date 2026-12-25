import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { AppState, Linking, Platform, ScrollView } from "react-native";

import { chooseCity } from "@/lib/explore/use-explore";
import type { VenueRow } from "@/lib/venue/resolve";
import type { Located } from "@/lib/venue/use-venue";

import { ExploreMapScreen } from "./explore-map-screen";

jest.mock("expo-router", () => ({
  Stack: jest.requireActual("@/components/stack-toolbar-mock").mockStack,
  router: { push: jest.fn() },
}));
jest.mock("expo-network", () => ({ useNetworkState: () => ({ isInternetReachable: true }) }));
const mockResolve = jest.fn<Promise<Located>, []>();
let mockFix: { lat: number; lng: number } | undefined;
jest.mock("@/lib/venue/use-venue", () => ({ useVenue: () => ({ fix: mockFix, resolve: mockResolve }) }));
const mockToast = jest.fn();
const mockErrorToast = jest.fn();
jest.mock("@/lib/ui/toast", () => ({
  showToast: (...args: unknown[]) => mockToast(...args),
  showErrorToast: (...args: unknown[]) => mockErrorToast(...args),
}));
jest.mock("@/lib/settings/use-measurement-units", () => ({
  useMeasurementUnits: () => ({ units: "imperial", failed: false }),
}));
jest.mock("@/lib/use-device-ready", () => ({
  useDeviceReady: () => false,
  useDeviceStatus: () => ({ status: "pending" }),
}));
let mockCityMuseums: VenueRow[] = [];
let mockHome: string | undefined;
jest.mock("@/lib/venue/refresh", () => ({ refreshVenueTableInBackground: jest.fn() }));
jest.mock("@/lib/venue/venue-db", () => ({
  regionAt: async () => mockHome,
  museumsInRegion: async () => mockCityMuseums,
  museumsNear: async () => [],
  onVenueMetadataChange: () => () => {},
}));
jest.mock("convex/react", () => ({
  useMutation: () => ({ withOptimisticUpdate: () => jest.fn() }),
  useQueries: () => ({}),
}));
jest.mock("@/lib/social/use-social-query", () => ({
  useBatchedSocialQuery: (_query: unknown, batches: { museumIds: string[] }[]) => ({
    data: batches.map(({ museumIds }) => museumIds),
    refresh: jest.fn(),
  }),
  useSocialQuery: (query: unknown, args: "skip" | { region?: string }) => {
    if (args === "skip") return { data: undefined, refresh: jest.fn() };
    const { getFunctionName } = jest.requireActual("convex/server");
    const { bayArea, cornwall, regions } = jest.requireActual("./__fixtures__/catalog");
    const data = {
      "exhibitions:regions": regions,
      "exhibitions:unlistedMuseumIds": [],
      "wantToSee:museums": [],
    }[getFunctionName(query) as string];
    return { data: data ?? (args.region === "country:GB" ? cornwall : bayArea), refresh: jest.fn() };
  },
}));

let mockLocationGranted = true;
jest.mock("expo-location", () => {
  const { createPermissionHook } = jest.requireActual("expo-modules-core");
  const read = async () => ({ granted: mockLocationGranted });
  return { useForegroundPermissions: createPermissionHook({ getMethod: read, requestMethod: read }) };
});
const mockSetCameraPosition = jest.fn();
jest.mock("expo-maps", () => {
  const { useImperativeHandle } = jest.requireActual("react");
  const { Pressable, View } = jest.requireActual("react-native");
  return {
    AppleMaps: {
      MapColorScheme: { LIGHT: "light" },
      View: function MockMap({
        ref,
        cameraPosition,
        markers,
        onMarkerClick,
      }: {
        ref: unknown;
        cameraPosition?: { coordinates: { latitude: number; longitude: number }; zoom: number };
        markers: { id: string; title: string }[];
        onMarkerClick?: (marker: { id: string }) => void;
      }) {
        useImperativeHandle(ref, () => ({ setCameraPosition: mockSetCameraPosition }));
        const camera = cameraPosition && [cameraPosition.coordinates.latitude, cameraPosition.coordinates.longitude];
        return (
          <View accessible accessibilityLabel={`Map around ${camera?.join(", ")} at zoom ${cameraPosition?.zoom}`}>
            {markers.map((marker) => (
              <Pressable
                key={marker.id}
                accessibilityRole="button"
                accessibilityLabel={`${marker.title} pin`}
                onPress={() => onMarkerClick?.(marker)}
              />
            ))}
          </View>
        );
      },
    },
  };
});

afterEach(() => {
  jest.restoreAllMocks();
  // Already a mock in React Native's preset, so `restoreAllMocks` leaves its calls.
  jest.mocked(AppState.addEventListener).mockClear();
  chooseCity(undefined);
  mockFix = undefined;
  mockCityMuseums = [];
  mockHome = undefined;
  mockLocationGranted = true;
  mockSetCameraPosition.mockClear();
  mockResolve.mockReset();
  mockToast.mockReset();
  mockErrorToast.mockReset();
});

it("reveals the selected museum at the top of the panel on every pin tap", async () => {
  jest.spyOn(Platform, "Version", "get").mockReturnValue("26.5");
  const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo");
  await render(<ExploreMapScreen />);
  expect(scrollTo).not.toHaveBeenCalled();

  for (const name of [
    "Oakland Museum of California",
    "San Francisco Museum of Modern Art",
    "San Francisco Museum of Modern Art",
  ]) {
    scrollTo.mockClear();
    await fireEvent.press(screen.getByRole("button", { name: `${name} pin` }));

    const selected = screen.getByRole("button", { name: new RegExp(`^${name}`), selected: true });
    expect(screen.getAllByRole("button", { name: / exhibitions?(,|$)/ })[0]).toBe(selected);
    expect(scrollTo).toHaveBeenCalledWith({ y: 0, animated: false });
  }
});

it("calls the museums nearby only in the phone’s own city, and counts a single museum as one", async () => {
  mockFix = { lat: 37.7749, lng: -122.4194 };
  mockHome = "sf-bay-area";
  await render(<ExploreMapScreen />);
  expect(await screen.findByRole("header", { name: "3 museums nearby" })).toBeOnTheScreen();

  await act(() => chooseCity("country:GB"));
  expect(await screen.findByRole("header", { name: "1 museum" })).toBeOnTheScreen();
});

it("centers the map on the phone from the header, once location is turned on in Settings", async () => {
  const appState = jest.spyOn(AppState, "addEventListener");
  mockResolve.mockResolvedValue({ fix: { lat: 37.7749, lng: -122.4194, at: 0 } });
  mockLocationGranted = false;
  await render(<ExploreMapScreen />);
  expect(await screen.findByText("3 museums")).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "My Location" })).toBeNull();

  mockLocationGranted = true;
  await act(async () => {
    for (const [event, listener] of appState.mock.calls) if (event === "change") listener("active");
  });
  await fireEvent.press(screen.getByRole("button", { name: "My Location" }));
  await waitFor(() =>
    expect(mockSetCameraPosition).toHaveBeenCalledWith(
      expect.objectContaining({ coordinates: { latitude: 37.7749, longitude: -122.4194 } }),
    ),
  );
  expect(mockErrorToast).not.toHaveBeenCalled();
});

it("says so when My location can’t find the phone, and tries again on Retry", async () => {
  mockResolve.mockResolvedValueOnce({ failure: "unavailable" });
  await render(<ExploreMapScreen />);
  await fireEvent.press(await screen.findByRole("button", { name: "My Location" }));
  await waitFor(() =>
    expect(mockErrorToast).toHaveBeenCalledWith("Couldn’t find your location.", expect.any(Function)),
  );
  expect(mockSetCameraPosition).not.toHaveBeenCalled();

  mockResolve.mockResolvedValueOnce({ fix: { lat: 37.7749, lng: -122.4194, at: 0 } });
  const [, retry] = mockErrorToast.mock.calls[0] as [string, () => void];
  retry();
  await waitFor(() => expect(mockSetCameraPosition).toHaveBeenCalledTimes(1));
});

it("points to Settings when My location finds location access off", async () => {
  const openSettings = jest.spyOn(Linking, "openSettings").mockResolvedValue(undefined);
  mockResolve.mockResolvedValue({ failure: "denied" });
  await render(<ExploreMapScreen />);
  await fireEvent.press(await screen.findByRole("button", { name: "My Location" }));
  await waitFor(() =>
    expect(mockToast).toHaveBeenCalledWith("Allow location in Settings to show where you are.", {
      label: "Settings",
      onPress: expect.any(Function),
    }),
  );
  const [, action] = mockToast.mock.calls[0] as [string, { onPress: () => void }];
  action.onPress();
  expect(openSettings).toHaveBeenCalledTimes(1);
  expect(mockSetCameraPosition).not.toHaveBeenCalled();
});

const venue = (name: string, lat: number, lng: number): VenueRow => ({
  id: name as VenueRow["id"],
  key: name,
  name,
  lat,
  lng,
  website: null,
  region: "sf-bay-area",
});
const mapCamera = () => screen.getByLabelText(/^Map around /).props.accessibilityLabel as string;
// About 60 km north of the Bay Area museums, so it frames on its own.
const NAPA = { lat: 38.4, lng: -122.4 };

it("keeps framing the museums as the map's share changes, until the person touches the map", async () => {
  await render(<ExploreMapScreen />);
  const map = await screen.findByLabelText(/^Map around /);
  const estimated = mapCamera();

  await fireEvent(map, "layout", { nativeEvent: { layout: { height: 500 } } });
  const measured = mapCamera();
  expect(measured).not.toBe(estimated);

  await fireEvent(map, "touchStart");
  await fireEvent(map, "layout", { nativeEvent: { layout: { height: 300 } } });
  expect(mapCamera()).toBe(measured);
});

it("keeps the map still while the list loads more pins", async () => {
  // Without a fix, museums listing shows lead and the rest follow by name, so nearer museums can arrive on page two.
  mockCityMuseums = [
    ...Array.from({ length: 197 }, (_, index) => venue(`Far ${index}`, 38.17, -122.27)),
    ...Array.from({ length: 53 }, (_, index) => venue(`Near ${index}`, 37.871, -122.266)),
  ];
  await render(<ExploreMapScreen />);
  expect(await screen.findByText("253 museums")).toBeOnTheScreen();
  const framed = mapCamera();

  await fireEvent(screen.getByTestId("museum-list"), "endReached");
  expect(screen.getAllByRole("button", { name: / pin$/ })).toHaveLength(253);
  expect(mapCamera()).toBe(framed);
});

it("keeps the map on the phone after My Location while the new fix re-sorts the list", async () => {
  mockCityMuseums = [venue("Napa Museum", NAPA.lat, NAPA.lng)];
  mockFix = { lat: 37.78, lng: -122.4 };
  const view = await render(<ExploreMapScreen />);
  expect(await screen.findByText("4 museums")).toBeOnTheScreen();
  const bayArea = mapCamera();
  // Untouched, the map follows the museums nearest a new fix.
  mockFix = NAPA;
  await view.rerender(<ExploreMapScreen />);
  const napa = mapCamera();
  expect(napa).not.toBe(bayArea);

  mockResolve.mockResolvedValue({ fix: { lat: 37.78, lng: -122.4, at: 0 } });
  await fireEvent.press(screen.getByRole("button", { name: "My Location" }));
  mockFix = { lat: 37.78, lng: -122.4 };
  await view.rerender(<ExploreMapScreen />);

  await waitFor(() =>
    expect(mockSetCameraPosition).toHaveBeenCalledWith(
      expect.objectContaining({ coordinates: { latitude: 37.78, longitude: -122.4 } }),
    ),
  );
  expect(mapCamera()).toBe(napa);
});

it("opens another city's map on its first page of pins, framing its museums again", async () => {
  mockCityMuseums = Array.from({ length: 250 }, (_, index) => venue(`Museum ${index}`, 37 + index / 1000, -122));
  await render(<ExploreMapScreen />);
  expect(await screen.findByText("253 museums")).toBeOnTheScreen();
  await fireEvent(screen.getByLabelText(/^Map around /), "touchStart");
  await fireEvent(screen.getByTestId("museum-list"), "endReached");
  expect(screen.getAllByRole("button", { name: / pin$/ })).toHaveLength(253);

  await act(() => chooseCity("country:GB"));

  expect(await screen.findByText("251 museums")).toBeOnTheScreen();
  expect(screen.getAllByRole("button", { name: / pin$/ })).toHaveLength(200);
  const framed = mapCamera();
  await fireEvent(screen.getByLabelText(/^Map around /), "layout", { nativeEvent: { layout: { height: 400 } } });
  expect(mapCamera()).not.toBe(framed);
});
