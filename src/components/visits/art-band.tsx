import { Image } from "expo-image";
import { useRef, type ReactElement, type ReactNode } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { WallFrame } from "@/components/collection/wall-frame";
import { wallpaperInk, wallpaperStyle } from "@/components/collection/wallpaper";
import { MotionPressable } from "@/components/motion-pressable";
import { ThemedText as Text } from "@/components/themed-text";
import { Colors, Spacing } from "@/constants/theme";
import { safeAreaBleed, useSafeAreaWidth } from "@/lib/ui/safe-area";
import type { Wallpaper } from "@/lib/wall/wall-layout";
import { fitWallFrame, wallFrameInset, type WallFrame as Frame } from "@/shared/wall/frames";

const ART_HEIGHT = 200;
const MIN_PIECE_WIDTH = 120;

export type BandArtwork = {
  key: string;
  title: string;
  artist: string | null;
  /** Width over height; a local photo's is unknown until it loads. */
  aspect?: number;
  photoCount?: number;
  /** Hangs the picture, which then holds only the artwork, in this frame. */
  frame?: Frame;
  onPress?: () => void;
  renderImage: (size: { width: number; height: number }) => ReactNode;
};

/** A visit's artworks hung in one row on its wallpaper, with wall labels; the row scrolls sideways. */
export function ArtBand({
  wallpaper,
  inset = 0,
  artworks,
  accessory,
  footer,
  onEndReached,
  initialOffset,
  onOffsetChange,
}: {
  wallpaper: Wallpaper;
  /** Inset from the safe edges when the band sits inside a feed card. */
  inset?: number;
  artworks: BandArtwork[];
  accessory?: ReactNode;
  footer?: ReactElement;
  onEndReached?: () => void;
  initialOffset?: number;
  onOffsetChange?: (offset: number) => void;
}) {
  const list = useRef<FlatList<BandArtwork>>(null);
  const restoring = useRef(initialOffset ?? 0);
  const width = useSafeAreaWidth();
  const insets = useSafeAreaInsets();
  const band = inset ? { style: undefined, contentContainerStyle: styles.track } : safeAreaBleed(styles.track, insets);
  const labelColor = wallpaperInk(wallpaper.color);
  // A wide artwork stops short of the screen edge so the next one still peeks in.
  const maxWidth = width - 2 * (Spacing.content + inset) - 48;
  return (
    <View style={[wallpaperStyle(wallpaper), band.style]}>
      <FlatList
        ref={list}
        testID="art-band"
        onContentSizeChange={() => {
          // A wide row can take several pages to reach the saved position.
          if (restoring.current > 0) list.current?.scrollToOffset({ offset: restoring.current, animated: false });
        }}
        onScrollBeginDrag={() => {
          restoring.current = 0;
        }}
        onScroll={({ nativeEvent: { contentOffset } }) => {
          if (contentOffset.x < restoring.current - 0.5) return;
          restoring.current = 0;
          onOffsetChange?.(Math.max(0, contentOffset.x));
        }}
        horizontal
        data={artworks}
        keyExtractor={(artwork) => artwork.key}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={band.contentContainerStyle}
        onEndReached={onEndReached}
        onEndReachedThreshold={0.5}
        ListFooterComponent={footer}
        ListFooterComponentStyle={styles.footer}
        renderItem={({ item }) => <BandPiece artwork={item} maxWidth={maxWidth} labelColor={labelColor} />}
      />
      {accessory && (
        // The wallpaper runs to the screen edges; controls laid over it stay inside the safe area.
        <View
          pointerEvents="box-none"
          style={[StyleSheet.absoluteFill, { left: inset ? 0 : insets.left, right: inset ? 0 : insets.right }]}
        >
          {accessory}
        </View>
      )}
    </View>
  );
}

function BandPiece({ artwork, maxWidth, labelColor }: { artwork: BandArtwork; maxWidth: number; labelColor: string }) {
  const { title, onPress, photoCount = 1 } = artwork;
  const artist = artwork.artist || "Artist unknown";
  const photos = photoCount > 1 ? `, ${photoCount} photos` : "";
  const ratio = artwork.aspect && Number.isFinite(artwork.aspect) && artwork.aspect > 0 ? artwork.aspect : 1;
  const { frame } = artwork;
  const framed = frame && fitWallFrame(frame, ratio, { width: maxWidth, height: ART_HEIGHT });
  const inset = framed ? wallFrameInset(frame, framed.width) * 2 : 0;
  const width = framed?.width ?? Math.min(ART_HEIGHT * ratio, maxWidth);
  const size = framed
    ? { width: framed.width - inset, height: framed.height - inset }
    : { width, height: width / ratio };
  const style = { width: Math.max(width, MIN_PIECE_WIDTH) };
  const content = (
    <>
      <View style={styles.hanging}>
        <View style={framed ?? [styles.print, size]}>
          {framed ? (
            <WallFrame frame={frame} {...framed}>
              {artwork.renderImage(size)}
            </WallFrame>
          ) : (
            artwork.renderImage(size)
          )}
          {photoCount > 1 && (
            <View style={styles.stack}>
              <Image
                source="sf:square.fill.on.square.fill"
                tintColor={Colors.light.overlayText}
                style={styles.stackSymbol}
                accessible={false}
              />
            </View>
          )}
        </View>
      </View>
      <View style={styles.label}>
        <Text style={[styles.artist, { color: labelColor }]}>{artist}</Text>
        <Text style={[styles.title, { color: labelColor }]}>{title}</Text>
      </View>
    </>
  );
  return onPress ? (
    <MotionPressable
      accessibilityRole="button"
      accessibilityLabel={`View ${title}${photos}`}
      accessibilityHint={artist}
      style={style}
      onPress={onPress}
    >
      {content}
    </MotionPressable>
  ) : (
    <View accessible accessibilityLabel={`${title}, ${artist}${photos}`} style={style}>
      {content}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { gap: 28, paddingHorizontal: Spacing.content, paddingTop: 28, paddingBottom: 20 },
  footer: { height: ART_HEIGHT, justifyContent: "center" },
  hanging: { height: ART_HEIGHT, justifyContent: "center" },
  print: {
    boxShadow: [
      { offsetX: 1, offsetY: 2, blurRadius: 2, color: "rgba(27,20,12,0.22)" },
      { offsetX: 2, offsetY: 5, blurRadius: 7, color: "rgba(27,20,12,0.18)" },
    ],
  },
  stack: {
    position: "absolute",
    top: 6,
    right: 6,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Colors.light.overlayScrim,
  },
  stackSymbol: { width: 12, height: 12 },
  label: { marginTop: 12, gap: 2 },
  artist: { fontSize: 12, lineHeight: 16, fontWeight: "600" },
  title: { fontSize: 12, lineHeight: 16 },
});
