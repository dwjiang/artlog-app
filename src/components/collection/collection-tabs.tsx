import type { ReactNode } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";

import { PanelCorners, Spacing } from "@/constants/theme";
import type { Wallpaper } from "@/lib/wall/wall-layout";

import { NativeSegmentedPicker } from "./native-segmented-picker";
import { wallpaperStyle } from "./wallpaper";

// The switch's padding and its two labels, which grow with the text. Together they leave room for All Artworks and Edit
// Wall beside it on a 375-point-wide iPhone.
const SWITCH = { padding: 52, labels: 88 };
const PANES = [
  { value: "wall", label: "Wall" },
  { value: "visits", label: "Visits" },
] as const;

/** One wallpaper pattern runs down the whole canvas, under rounded top corners unless `square`. */
export function WallBackdrop({
  wallpaper,
  square = false,
  minHeight,
  bottomInset = 0,
}: {
  wallpaper: Wallpaper;
  square?: boolean;
  minHeight?: number;
  bottomInset?: number;
}) {
  return (
    <View
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        wallpaperStyle(wallpaper),
        !square && PanelCorners.first,
        { minHeight, bottom: -bottomInset },
      ]}
    />
  );
}

/** The Wall/Visits switch above a collection, with the open pane's `TabActions` beside it. */
export function CollectionTabs({
  pane,
  onSwitch,
  children,
}: {
  pane: "wall" | "visits";
  onSwitch: () => void;
  children?: ReactNode;
}) {
  const { fontScale } = useWindowDimensions();
  const width = fontScale >= 1.5 ? "100%" : SWITCH.padding + SWITCH.labels * fontScale;
  return (
    <View style={styles.bar}>
      <View style={{ width }}>
        <NativeSegmentedPicker
          compact
          grouped
          singleRow
          label="Collection view"
          value={pane}
          options={[...PANES]}
          onChange={(next) => {
            if (next !== pane) onSwitch();
          }}
        />
      </View>
      {children}
    </View>
  );
}

/** The buttons at the trailing end of `CollectionTabs`; at accessibility text sizes each takes a line of its own. */
export function TabActions({ children }: { children: ReactNode }) {
  const stacked = useWindowDimensions().fontScale >= 1.5;
  return <View style={[styles.actions, stacked && { width: "100%" }]}>{children}</View>;
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: Spacing.two,
    paddingHorizontal: Spacing.content,
    paddingTop: Spacing.one,
    paddingBottom: Spacing.three,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: Spacing.two,
    maxWidth: "100%",
  },
});
