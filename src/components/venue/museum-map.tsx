import * as Sentry from "@sentry/react-native";
import { AppleMaps } from "expo-maps";
import { Platform, StyleSheet, View } from "react-native";

import { ThemedText } from "@/components/themed-text";
import { Gallery, Radius, Spacing } from "@/constants/theme";
import type { Coordinate } from "@/lib/venue/resolve";

export type MuseumPin = Coordinate & { key: string; name: string };

// On iOS 17, Expo Maps cannot select markers, so the map is a preview for the list below it.
export function MuseumMap({
  center,
  pins,
  selectedKey,
  onSelect,
}: {
  center: Coordinate;
  pins: MuseumPin[];
  selectedKey?: string;
  onSelect: (key: string) => void;
}) {
  const canSelect = Number.parseInt(String(Platform.Version), 10) >= 18;
  return (
    <View style={styles.container}>
      <Sentry.Mask pointerEvents={canSelect ? "auto" : "none"} accessibilityElementsHidden={!canSelect}>
        <AppleMaps.View
          style={styles.map}
          colorScheme={AppleMaps.MapColorScheme.LIGHT}
          cameraPosition={{ coordinates: { latitude: center.lat, longitude: center.lng }, zoom: 16 }}
          markers={pins.map((pin) => ({
            id: pin.key,
            title: pin.name,
            systemImage: "building.columns",
            tintColor: pin.key === selectedKey ? Gallery.accent : Gallery.controlBorder,
            coordinates: { latitude: pin.lat, longitude: pin.lng },
          }))}
          properties={{ isMyLocationEnabled: true, selectionEnabled: false }}
          uiSettings={{
            compassEnabled: false,
            myLocationButtonEnabled: false,
            scaleBarEnabled: false,
            togglePitchEnabled: false,
          }}
          onMarkerClick={(marker) => {
            if (marker.id) onSelect(marker.id);
          }}
        />
      </Sentry.Mask>
      {!canSelect && (
        <ThemedText type="small" themeColor="textSecondary">
          Choose a museum from the list below.
        </ThemedText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: Spacing.one },
  map: { height: 190, borderRadius: Radius.card, overflow: "hidden" },
});
