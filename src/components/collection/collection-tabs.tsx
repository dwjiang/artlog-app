import { Image } from "expo-image";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ThemedText as Text } from "@/components/themed-text";
import { CompactBarMaxTextScale, Gallery, Spacing } from "@/constants/theme";
import { playSelectionHaptic } from "@/lib/ui/haptics";
import type { Wallpaper } from "@/lib/wall/wall-layout";

import { wallpaperInk, wallpaperStyle } from "./wallpaper";

const HEIGHT = 52;

export function CollectionTabs({ surface, onSwitch }: { surface: Wallpaper | "visits"; onSwitch: () => void }) {
  const { left, right } = useSafeAreaInsets();
  const wall = surface !== "visits";
  const tabs = [
    { label: "Wall", icon: "sf:rectangle.split.2x2", selected: wall, paddingLeft: left },
    { label: "Visits", icon: "sf:building.columns", selected: !wall, paddingRight: right },
  ] as const;
  const active = wall ? wallpaperStyle(surface, HEIGHT) : { backgroundColor: Gallery.paper };
  const ink = wall ? wallpaperInk(surface.color) : Gallery.accent;
  return (
    <View style={[styles.row, { marginLeft: -left, marginRight: -right }]}>
      {tabs.map(({ label, icon, selected, ...padding }) => {
        const color = selected ? ink : Gallery.widgetCaption;
        return (
          <Pressable
            key={label}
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
              selected ? active : styles.inactive,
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
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", height: HEIGHT, backgroundColor: Gallery.groupedBackground },
  tab: {
    width: "50%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: Spacing.two,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    overflow: "hidden",
  },
  inactive: {
    flexShrink: 1,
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
