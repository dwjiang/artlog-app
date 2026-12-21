import { ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { NativeSegmentedPicker } from "@/components/collection/native-segmented-picker";
import type { FramedPicture } from "@/components/collection/wall-artwork";
import { WallFramePicker } from "@/components/collection/wall-options";
import { TRAY_HEIGHT, WallpaperChoices, WallpaperEditor } from "@/components/collection/wallpaper-editor";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, GroupedPanel, PanelLayout, PinnedFooterBorder, Spacing } from "@/constants/theme";
import { useHorizontalSafeAreaPadding, useSafeAreaWidth } from "@/lib/ui/safe-area";
import type { Wallpaper } from "@/lib/wall/wall-layout";
import type { WallFrame } from "@/shared/wall/frames";

export type StyleTab = "wallpaper" | "frames";

/** The post's wallpaper and its artworks' frames, under the band that previews them. */
export function ShareStyleTray({
  tab,
  onTabChange,
  wallpaper,
  onWallpaperChange,
  artwork,
  onFrameChange,
}: {
  tab: StyleTab;
  onTabChange: (tab: StyleTab) => void;
  wallpaper: Wallpaper;
  onWallpaperChange: (wallpaper: Wallpaper) => void;
  /** The artwork being framed; absent when no photo in the post can take a frame. */
  artwork?: FramedPicture & { frame: WallFrame };
  onFrameChange: (frame: WallFrame) => void;
}) {
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const headerPadding = useHorizontalSafeAreaPadding(styles.header);
  const contentPadding = useHorizontalSafeAreaPadding(styles.content);
  const gridWidth = useSafeAreaWidth() - 2 * (PanelLayout.paddingHorizontal + GroupedPanel.padding);
  const tray = [styles.tray, { paddingBottom: insets.bottom }];
  if (!artwork) {
    return (
      <View style={tray}>
        <WallpaperEditor value={wallpaper} onChange={onWallpaperChange} />
      </View>
    );
  }
  return (
    <View style={tray}>
      {/* One height for both tabs, so switching never moves the band or the control under the finger. */}
      <View style={{ height: height * TRAY_HEIGHT }}>
        <View style={[styles.header, headerPadding]}>
          <NativeSegmentedPicker
            grouped
            singleRow
            label="Style"
            value={tab}
            options={[
              { value: "wallpaper", label: "Wallpaper" },
              { value: "frames", label: "Frames" },
            ]}
            onChange={onTabChange}
          />
        </View>
        {tab === "wallpaper" ? (
          <WallpaperChoices value={wallpaper} onChange={onWallpaperChange} />
        ) : (
          <ScrollView alwaysBounceVertical={false} contentContainerStyle={[styles.content, contentPadding]}>
            <View style={styles.card}>
              <View style={{ gap: Spacing.one }}>
                <Text variant="section" accessibilityRole="header">
                  {artwork.artwork.title}
                </Text>
                <Text variant="secondary" themeColor="textSecondary">
                  This also updates your wall and past posts.
                </Text>
              </View>
              <WallFramePicker gridWidth={gridWidth} piece={artwork} value={artwork.frame} onChange={onFrameChange} />
            </View>
          </ScrollView>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  tray: { backgroundColor: Gallery.groupedBackground, ...PinnedFooterBorder },
  header: { paddingHorizontal: Spacing.content, paddingVertical: Spacing.compact },
  content: { ...PanelLayout, paddingBottom: Spacing.three },
  card: { ...GroupedPanel, gap: Spacing.compact },
});
