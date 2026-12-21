import { Image } from "expo-image";
import { ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";

import { MotionPressable } from "@/components/motion-pressable";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, GroupedPanel, PanelLayout, Radius, Spacing } from "@/constants/theme";
import { useHorizontalSafeAreaPadding } from "@/lib/ui/safe-area";
import type { Wallpaper } from "@/lib/wall/wall-layout";

import { wallPatterns, wallpaperInk, wallpaperStyle } from "./wallpaper";

type WallpaperProps = { value: Wallpaper; onChange: (value: Wallpaper) => void };

/** The share of the window a styling tray takes, leaving the wallpaper it changes in view above it. */
export const TRAY_HEIGHT = 0.48;

export function WallpaperEditor(props: WallpaperProps) {
  const { height } = useWindowDimensions();
  const headerPadding = useHorizontalSafeAreaPadding(styles.header);
  return (
    <View style={{ maxHeight: height * TRAY_HEIGHT }}>
      <View style={[styles.header, headerPadding]}>
        <Text variant="section" accessibilityRole="header">
          Wallpaper
        </Text>
      </View>
      <WallpaperChoices {...props} />
    </View>
  );
}

export function WallpaperChoices({ value, onChange }: WallpaperProps) {
  const { fontScale } = useWindowDimensions();
  const contentPadding = useHorizontalSafeAreaPadding(styles.content);
  const colorName = Gallery.colors.find((color) => color.value === value.color)?.name;
  const columns = fontScale > 1.4 ? 1 : 3;
  return (
    <ScrollView alwaysBounceVertical={false} contentContainerStyle={[styles.content, contentPadding]}>
      <View style={styles.card}>
        <View style={styles.heading}>
          <Text variant="section" accessibilityRole="header">
            Color
          </Text>
          <Text variant="secondary" themeColor="textSecondary">
            {colorName}
          </Text>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.choices}>
          {Gallery.colors.map(({ name, value: color }) => {
            const selected = color === value.color;
            return (
              <MotionPressable
                key={color}
                accessibilityRole="button"
                accessibilityLabel={name}
                accessibilityState={{ selected }}
                onPress={() => onChange({ ...value, color })}
                style={styles.colorTarget}
              >
                <View style={[styles.color, { backgroundColor: color }, selected && styles.selected]}>
                  {selected && <Image source="sf:checkmark" style={styles.check} tintColor={wallpaperInk(color)} />}
                </View>
              </MotionPressable>
            );
          })}
        </ScrollView>
      </View>
      <View style={styles.card}>
        <Text variant="section" accessibilityRole="header">
          Design
        </Text>
        <View style={styles.grid}>
          {wallPatterns.map(({ name, value: pattern }) => {
            const selected = pattern === value.pattern;
            return (
              <MotionPressable
                key={name}
                accessibilityRole="button"
                accessibilityLabel={name}
                accessibilityState={{ selected }}
                onPress={() => onChange({ ...value, pattern })}
                style={[styles.design, { width: columns === 1 ? "100%" : "33.33%" }]}
              >
                <View style={[styles.tile, wallpaperStyle({ ...value, pattern }), selected && styles.selected]}>
                  {selected && (
                    <Image source="sf:checkmark" style={styles.check} tintColor={wallpaperInk(value.color)} />
                  )}
                </View>
                <Text
                  variant="secondary"
                  style={{
                    textAlign: "center",
                    color: selected ? Gallery.accent : Gallery.muted,
                    fontWeight: selected ? "600" : "400",
                  }}
                >
                  {name}
                </Text>
              </MotionPressable>
            );
          })}
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: Spacing.content, paddingVertical: Spacing.compact },
  content: { ...PanelLayout, paddingBottom: Spacing.three },
  card: { ...GroupedPanel, gap: Spacing.compact },
  heading: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "baseline" },
  choices: { padding: Spacing.one, gap: Spacing.compact },
  colorTarget: { width: 44, height: 48, alignItems: "center", justifyContent: "center" },
  color: {
    width: 42,
    height: 42,
    borderRadius: Radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Gallery.controlBorder,
    alignItems: "center",
    justifyContent: "center",
  },
  selected: { outlineWidth: 2, outlineOffset: 3, outlineColor: Gallery.accent },
  check: { width: 20, height: 20 },
  grid: { flexDirection: "row", flexWrap: "wrap", rowGap: Spacing.compact, paddingTop: Spacing.one },
  design: { gap: Spacing.two, paddingHorizontal: 6 },
  tile: {
    height: 58,
    borderRadius: Radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Gallery.softBorder,
    alignItems: "center",
    justifyContent: "center",
  },
});
