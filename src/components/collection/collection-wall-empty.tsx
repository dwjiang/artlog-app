import { Image } from "expo-image";
import { StyleSheet, useWindowDimensions, View } from "react-native";

import { introArtworks } from "@/components/guest/artwork-preview";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, GroupedPanel, Spacing } from "@/constants/theme";
import type { Wallpaper } from "@/lib/wall/wall-layout";

import { GalleryButton } from "./gallery-button";
import { WallFrame } from "./wall-frame";
import { wallpaperInk } from "./wallpaper";

export function CollectionWallEmpty({
  hasSavedArt,
  signedIn,
  loadRequired,
  disabled,
  onPress,
  wallpaper,
}: {
  hasSavedArt: boolean;
  signedIn: boolean;
  loadRequired: boolean;
  disabled: boolean;
  onPress: () => void;
  wallpaper: Wallpaper;
}) {
  const { height, fontScale } = useWindowDimensions();
  const icon = loadRequired ? "arrow.clockwise" : hasSavedArt ? "plus" : "camera.viewfinder";
  const wall = <Text style={styles.highlight}>wall</Text>;

  return (
    <View style={styles.content}>
      <View
        accessibilityElementsHidden
        pointerEvents="none"
        style={[styles.illustration, hasSavedArt && styles.transfer, height < 750 && styles.compact]}
      >
        {hasSavedArt ? (
          <>
            <View style={styles.stack}>
              {[
                { art: introArtworks.lilies, left: 0, rotate: "-12deg" },
                { art: introArtworks.stars, left: 20, rotate: "14deg" },
                { art: introArtworks.pearl, left: 9, rotate: "6deg" },
              ].map(({ art, left, rotate }) => (
                <View key={art.title} style={[styles.print, { left, transform: [{ rotate }] }]}>
                  <Image source={art.source} contentFit="cover" style={styles.artwork} />
                </View>
              ))}
            </View>
            <Image source="sf:arrow.right" tintColor={wallpaperInk(wallpaper.color)} style={styles.arrow} />
          </>
        ) : (
          <View style={{ top: -12 }}>
            <WallFrame frame="oak" width={86} height={64}>
              <View style={styles.blank} />
            </WallFrame>
          </View>
        )}
        <WallFrame frame="gilt" width={98} height={114}>
          <View style={styles.target}>
            <Image source={`sf:${icon}`} tintColor={Gallery.accent} style={styles.symbol} />
          </View>
        </WallFrame>
        {!hasSavedArt && (
          <View style={{ top: 9 }}>
            <WallFrame frame="mat" width={70} height={76}>
              <View style={styles.blank} />
            </WallFrame>
          </View>
        )}
      </View>
      <View style={styles.card}>
        <Text
          accessibilityRole="header"
          variant="display"
          style={[styles.title, { maxWidth: 240 * fontScale, marginBottom: loadRequired ? 15 : 9 }]}
        >
          {loadRequired ? <>Your {wall} hasn’t loaded yet.</> : <>No artworks on your {wall} yet.</>}
        </Text>
        {!loadRequired && (
          <Text themeColor="textSecondary" style={[styles.detail, { maxWidth: 170 * fontScale }]}>
            {hasSavedArt
              ? `Choose saved artworks for your ${signedIn ? "public wall" : "wall"}.`
              : "Scan an artwork to add it to your collection."}
          </Text>
        )}
        <GalleryButton
          label={loadRequired ? "Load Wall" : hasSavedArt ? "Choose Artworks" : "Scan Artwork"}
          icon={icon}
          variant="filled"
          fullWidth
          minHeight={48}
          disabled={disabled}
          onPress={onPress}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  content: {
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
    paddingHorizontal: 18,
    paddingTop: Spacing.compact,
    gap: Spacing.three,
  },
  illustration: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    height: 139,
    gap: 14,
  },
  transfer: { gap: 27 },
  compact: { height: 98, transform: [{ scale: 0.7 }] },
  stack: { width: 95, height: 104 },
  print: {
    position: "absolute",
    top: 7,
    width: 73,
    height: 90,
    padding: Spacing.one,
    backgroundColor: Gallery.paper,
    boxShadow: "0 3px 6px rgba(52,73,104,0.22)",
  },
  artwork: { flex: 1 },
  arrow: { width: 28, height: 28 },
  blank: { flex: 1, backgroundColor: "#FBFAF6" },
  target: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: Gallery.highlight },
  symbol: { width: 30, height: 30 },
  card: { ...GroupedPanel, alignItems: "center", padding: 22 },
  title: { textAlign: "center", fontSize: 29, lineHeight: 33 },
  highlight: { backgroundColor: Gallery.pastels.blue.ground },
  detail: { textAlign: "center", fontSize: 15, lineHeight: 21, marginBottom: 15 },
});
