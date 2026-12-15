import { Image } from "expo-image";
import { useState, type ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { Gallery } from "@/constants/theme";
import type { ExhibitionCategory } from "@/shared/exhibitions/category";

/** What a missing picture showed: a museum, an artwork, or what a show mainly displays. */
export type PlaceholderSubject = "museum" | "artwork" | ExhibitionCategory;

const SYMBOLS: Record<PlaceholderSubject, string> = {
  museum: "building.columns.fill",
  artwork: "photo.artframe",
  mixed: "photo.artframe",
  painting: "paintpalette.fill",
  drawing_prints: "pencil.and.scribble",
  photography: "camera.fill",
  sculpture_installation: "cube.fill",
  film_video_digital: "film.fill",
  ceramics_craft: "cup.and.saucer.fill",
  textiles_fashion: "hanger",
  design_architecture: "pencil.and.ruler.fill",
  sound_performance: "waveform",
  science_nature: "leaf.fill",
  ancient_archaeology: "fossil.shell.fill",
  history_archives: "book.closed.fill",
};

/** The same seed always gets the same pastel, so an item keeps its tile on every screen. */
export function placeholderTone(seed: string) {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return Gallery.placeholders[hash % Gallery.placeholders.length];
}

/**
 * Stands in for a missing picture: a pastel tile, picked by `seed` (the item's title or name) so neighbors differ, with
 * the subject's symbol large and centered. `children` lay out over the tile without moving the symbol. Without a
 * `label` the tile stays out of VoiceOver, for controls that already name their subject.
 */
export function ImagePlaceholder({
  subject,
  seed = subject,
  label,
  style,
  children,
}: {
  subject: PlaceholderSubject;
  seed?: string;
  label?: string;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
}) {
  const [box, setBox] = useState({ width: 0, height: 0 });
  const tone = placeholderTone(seed);
  const side = Math.min(box.width, box.height);
  const symbol = Math.round(side * (side < 80 ? 0.6 : 0.56));
  return (
    <View
      accessible={!!label}
      accessibilityRole={label ? "image" : undefined}
      accessibilityLabel={label}
      style={[styles.tile, style, { backgroundColor: tone.ground }]}
      onLayout={({ nativeEvent: { layout } }) => setBox({ width: layout.width, height: layout.height })}
    >
      {symbol > 0 && (
        <Image
          source={`sf:${SYMBOLS[subject]}`}
          tintColor={tone.symbol}
          contentFit="contain"
          accessible={false}
          style={[
            styles.symbol,
            { width: symbol, height: symbol, left: (box.width - symbol) / 2, top: (box.height - symbol) / 2 },
          ]}
        />
      )}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  tile: { overflow: "hidden" },
  symbol: { position: "absolute" },
});
