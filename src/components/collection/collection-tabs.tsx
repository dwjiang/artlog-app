import { Image } from "expo-image";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ThemedText as Text } from "@/components/themed-text";
import { CompactBarMaxTextScale, Gallery, Spacing } from "@/constants/theme";
import { playSelectionHaptic } from "@/lib/ui/haptics";
import type { Wallpaper } from "@/lib/wall/wall-layout";

import { wallpaperInk, wallpaperStyle } from "./wallpaper";

const HEIGHT = 52;

/** A single pattern runs from the selected tab through the canvas, even as the wall scrolls. */
export function WallBackdrop({
  wallpaper,
  joined = false,
  minHeight,
  bottomInset = 0,
}: {
  wallpaper: Wallpaper;
  joined?: boolean;
  minHeight?: number;
  bottomInset?: number;
}) {
  return (
    <View
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        wallpaperStyle(wallpaper),
        { top: joined ? -HEIGHT : 0, minHeight, bottom: -bottomInset },
      ]}
    />
  );
}

export function CollectionTabs({ surface, onSwitch }: { surface: Wallpaper | "visits"; onSwitch: () => void }) {
  const { left, right } = useSafeAreaInsets();
  const wall = surface !== "visits";
  const tabs = [
    { label: "Wall", icon: "sf:rectangle.split.2x2", selected: wall, paddingLeft: left },
    { label: "Visits", icon: "sf:building.columns", selected: !wall, paddingRight: right },
  ] as const;
  const ink = wall ? wallpaperInk(surface.color) : Gallery.accent;
  return (
    <View style={[styles.row, { marginLeft: -left, marginRight: -right }]}>
      {tabs.map(({ label, icon, selected, ...padding }) => {
        const color = selected ? ink : Gallery.widgetCaption;
        return (
          <View key={label} style={[styles.slot, !(wall && selected) && styles.track]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected }}
              onPress={() => {
                if (selected) return;
                playSelectionHaptic();
                onSwitch();
              }}
              style={({ pressed }) => [
                styles.tab,
                padding,
                selected ? (wall ? styles.wall : styles.visits) : styles.inactive,
                pressed && !selected && styles.pressed,
              ]}
            >
              <Image source={icon} tintColor={color} accessible={false} style={styles.icon} />
              <Text
                variant="button"
                maxFontSizeMultiplier={CompactBarMaxTextScale}
                style={{ color, fontWeight: selected ? "600" : "500" }}
              >
                {label}
              </Text>
            </Pressable>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", height: HEIGHT },
  slot: { flex: 1, overflow: "hidden" },
  track: { backgroundColor: Gallery.groupedBackground },
  tab: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: Spacing.two,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
  },
  // The slot clips the outline to the two corners, leaving the wallpaper visible through the tab.
  wall: { outlineColor: Gallery.groupedBackground, outlineWidth: Spacing.compact },
  visits: { backgroundColor: Gallery.paper },
  inactive: {
    marginHorizontal: 3,
    marginTop: Spacing.one,
    paddingBottom: Spacing.one,
    borderTopLeftRadius: 19,
    borderTopRightRadius: 19,
    backgroundColor: Gallery.separator,
  },
  pressed: { opacity: 0.65 },
  icon: { width: 19, height: 19 },
});
