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
import { FULL_FRAME_WIDTH, wallFrameInset, type WallFrame as Frame } from "@/shared/wall/frames";

const VISIT_FRAMES = ["oak", "gilt", "walnut", "mat"] as const;
const ART_HEIGHT = 164;
const PREVIEW_HEIGHT = 130;
const MIN_PIECE_WIDTH = 120;

export type BandArtwork = {
  key: string;
  title: string;
  artist: string | null;
  /** Width over height; a local photo's is unknown until it loads. */
  aspect?: number;
  photoCount?: number;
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
  /** Horizontal gutter of the compact sharing preview. The published band runs to the screen edges. */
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
  const band = inset
    ? { style: undefined, contentContainerStyle: styles.preview }
    : safeAreaBleed(styles.track, insets);
  const labelColor = wallpaperInk(wallpaper.color);
  // A wide artwork stops short of the screen edge so the next one still peeks in.
  const maxWidth = Math.max(MIN_PIECE_WIDTH, width - 2 * (Spacing.content + inset) - 48);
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
        renderItem={({ item, index }) => (
          <BandPiece
            artwork={item}
            frame={VISIT_FRAMES[index % VISIT_FRAMES.length]}
            maxWidth={maxWidth}
            labelColor={inset ? undefined : labelColor}
          />
        )}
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

function BandPiece({
  artwork,
  frame,
  maxWidth,
  labelColor,
}: {
  artwork: BandArtwork;
  frame: Frame;
  maxWidth: number;
  labelColor?: string;
}) {
  const { title, onPress, photoCount = 1 } = artwork;
  const artist = artwork.artist || "Artist unknown";
  const photos = photoCount > 1 ? `, ${photoCount} photos` : "";
  const ratio = artwork.aspect && Number.isFinite(artwork.aspect) && artwork.aspect > 0 ? artwork.aspect : 1;
  const height = labelColor ? ART_HEIGHT : PREVIEW_HEIGHT;
  // Below FULL_FRAME_WIDTH the border is proportional to the outside width, not the photo.
  const border = 2 * wallFrameInset(frame, FULL_FRAME_WIDTH);
  const full = (height - border) * ratio + border;
  const scaled = (height * ratio) / (1 + ((ratio - 1) * border) / FULL_FRAME_WIDTH);
  const width = Math.min(maxWidth, full >= FULL_FRAME_WIDTH ? full : scaled);
  const inset = wallFrameInset(frame, width);
  const size = { width: width - 2 * inset, height: (width - 2 * inset) / ratio };
  const style = { width: Math.max(width, MIN_PIECE_WIDTH) };
  const content = (
    <>
      <View style={{ height, justifyContent: "center" }}>
        <WallFrame frame={frame} width={width} height={size.height + 2 * inset}>
          {artwork.renderImage(size)}
          {photoCount > 1 && (
            <View style={[styles.stack, { top: inset + 6, right: inset + 6 }]}>
              <Image
                source="sf:square.fill.on.square.fill"
                tintColor={Colors.light.overlayText}
                style={styles.stackSymbol}
                accessible={false}
              />
            </View>
          )}
        </WallFrame>
      </View>
      {labelColor && (
        <View style={styles.label}>
          <Text style={[styles.artist, { color: labelColor }]}>{artist}</Text>
          <Text style={[styles.title, { color: labelColor }]}>{title}</Text>
        </View>
      )}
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
  track: { gap: 22, paddingHorizontal: Spacing.content, paddingTop: 22, paddingBottom: 17 },
  preview: { gap: Spacing.content, padding: Spacing.content },
  footer: { height: ART_HEIGHT, justifyContent: "center" },
  stack: {
    position: "absolute",
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Colors.light.overlayScrim,
  },
  stackSymbol: { width: 12, height: 12 },
  label: { marginTop: 12, gap: 2 },
  artist: { fontSize: 13, lineHeight: 17, fontWeight: "600" },
  title: { fontSize: 13, lineHeight: 17 },
});
