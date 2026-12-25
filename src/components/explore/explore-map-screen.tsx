import * as Sentry from "@sentry/react-native";
import { AppleMaps, type CameraPosition } from "expo-maps";
import { Stack } from "expo-router";
import { useRef, useState, type RefObject } from "react";
import { FlatList, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, PanelLayout, Spacing } from "@/constants/theme";
import { nearbyMuseums } from "@/lib/explore/lists";
import { museumMapCamera } from "@/lib/explore/map-camera";
import type { ExploreMuseum } from "@/lib/explore/types";
import { useExplore } from "@/lib/explore/use-explore";
import { showLocationFailure, useLocationPermission } from "@/lib/explore/use-my-location";
import { reportError } from "@/lib/observability";
import { useVenue, type VenueView } from "@/lib/venue/use-venue";

import { ExploreState } from "./explore-state";
import { MuseumRow } from "./museum-list-screen";

// The list sits below the map because Apple's Maps terms forbid hiding MapKit's logo and Legal link.
const PANEL = 0.45;
// MapKit draws every pin unclustered, and a country's thousands of museums stall panning, so the list and its pins load
// the nearest in pages as the list scrolls.
const PAGE = 200;
// A few blocks around the phone.
const MY_LOCATION_ZOOM = 14;
// The map's pan would win over the stack's back swipe, so the screen edge where that swipe starts keeps touches off it.
const BACK_SWIPE_EDGE = 24;

// expo-maps reapplies the camera prop whenever its value changes, so once the person touches the map or asks for My
// Location the prop holds the framing it had then, until the city changes.
type MapCamera = { owner: "framing" } | { owner: "person"; position: CameraPosition | undefined };
type CityMap = { cityId: string; loaded: number; camera: MapCamera };

/** Centers the map on a fresh fix rather than MapKit's own location, which stays put without saying why. */
function centerOnPhone(resolve: VenueView["resolve"], map: RefObject<AppleMaps.MapView | null>) {
  resolve()
    .then((located) => {
      if (located && "failure" in located) {
        showLocationFailure(located.failure, () => centerOnPhone(resolve, map));
      } else if (located) {
        return map.current?.setCameraPosition({
          coordinates: { latitude: located.fix.lat, longitude: located.fix.lng },
          zoom: MY_LOCATION_ZOOM,
        });
      }
    })
    .catch((cause: unknown) => reportError(cause, "explore.map.location", { level: "warning" }));
}

export function ExploreMapScreen() {
  const explore = useExplore();
  const { bottom, left, right } = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [mapHeight, setMapHeight] = useState(height * (1 - PANEL));
  const [selected, setSelected] = useState<string>();
  const [cityMap, setCityMap] = useState<CityMap>();
  const list = useRef<FlatList<ExploreMuseum>>(null);
  const map = useRef<AppleMaps.MapView>(null);
  const [location] = useLocationPermission();
  const { resolve } = useVenue();
  const { data } = explore;
  if (!data) return <ExploreState view={explore} subject="museums" />;
  const cityId = data.city.id;
  const forCity = (state: CityMap | undefined): CityMap =>
    state?.cityId === cityId ? state : { cityId, loaded: PAGE, camera: { owner: "framing" } };
  const shown = forCity(cityMap);
  const all = nearbyMuseums(data);
  const nearby = all.slice(0, shown.loaded);
  // A tapped pin's museum leads the list; Expo Maps reports marker taps from iOS 18.
  const museums = [...nearby].sort((a, b) => Number(b.id === selected) - Number(a.id === selected));
  const canSelect = Number.parseInt(String(Platform.Version), 10) >= 18;
  // Framed on the first page alone, so pins added as the list scrolls never move the map.
  const framing = museumMapCamera(all.slice(0, PAGE), mapHeight / height, width / mapHeight);
  const camera = shown.camera.owner === "framing" ? framing : shown.camera.position;
  const holdCamera = () =>
    setCityMap((previous) => {
      const current = forCity(previous);
      return current.camera.owner === "person"
        ? current
        : { ...current, camera: { owner: "person", position: framing } };
    });
  return (
    <View style={styles.root}>
      <Stack.Screen options={{ title: data.city.name }} />
      {location?.granted && (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon="location"
            accessibilityLabel="My Location"
            tintColor={Gallery.ink}
            onPress={() => {
              holdCamera();
              centerOnPhone(resolve, map);
            }}
          />
        </Stack.Toolbar>
      )}
      <Sentry.Mask
        style={styles.map}
        onLayout={(event) => setMapHeight(event.nativeEvent.layout.height)}
        onTouchStart={holdCamera}
      >
        <AppleMaps.View
          ref={map}
          style={StyleSheet.absoluteFill}
          colorScheme={AppleMaps.MapColorScheme.LIGHT}
          cameraPosition={camera}
          markers={nearby.map((museum) => ({
            id: museum.id,
            title: museum.name,
            systemImage: "building.columns",
            tintColor: museum.id === selected ? Gallery.accent : Gallery.ink,
            coordinates: { latitude: museum.lat, longitude: museum.lng },
          }))}
          properties={{ isMyLocationEnabled: true, selectionEnabled: false }}
          // MapKit keeps its own controls inside the safe area, below the transparent header, so the location button
          // lives in the header instead.
          uiSettings={{
            compassEnabled: false,
            myLocationButtonEnabled: false,
            scaleBarEnabled: false,
            togglePitchEnabled: false,
          }}
          onMarkerClick={
            canSelect
              ? (marker) => {
                  if (marker.id) {
                    setSelected(marker.id);
                    list.current?.scrollToOffset({ offset: 0, animated: false });
                  }
                }
              : undefined
          }
        />
        <View collapsable={false} style={styles.backSwipeEdge} />
      </Sentry.Mask>
      <View style={[styles.sheet, { paddingBottom: bottom, paddingLeft: left, paddingRight: right }]}>
        <Text variant="section" accessibilityRole="header" style={styles.heading}>
          {`${all.length.toLocaleString()} ${all.length === 1 ? "museum" : "museums"}${data.nearby ? " nearby" : ""}`}
        </Text>
        <FlatList
          ref={list}
          testID="museum-list"
          contentContainerStyle={styles.rows}
          data={museums}
          onEndReached={() => {
            if (shown.loaded < all.length) {
              setCityMap((previous) => ({ ...forCity(previous), loaded: shown.loaded + PAGE }));
            }
          }}
          keyExtractor={(museum) => museum.id}
          renderItem={({ item, index }) => (
            <MuseumRow
              data={data}
              museum={item}
              selected={item.id === selected}
              first={index === 0}
              last={index === museums.length - 1}
            />
          )}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Gallery.groupedBackground },
  map: { flex: 1 },
  rows: { paddingHorizontal: PanelLayout.paddingHorizontal },
  backSwipeEdge: { position: "absolute", top: 0, bottom: 0, left: 0, width: BACK_SWIPE_EDGE },
  sheet: {
    maxHeight: `${PANEL * 100}%`,
    backgroundColor: Gallery.groupedBackground,
    paddingTop: Spacing.three,
    shadowColor: Gallery.ink,
    shadowOpacity: 0.12,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: -4 },
  },
  heading: { paddingHorizontal: Spacing.content, paddingBottom: Spacing.two },
});
