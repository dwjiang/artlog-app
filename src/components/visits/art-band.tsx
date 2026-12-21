import { Image } from "expo-image";
import { useEffect, useRef, type ReactElement, type ReactNode } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { WallFrame } from "@/components/collection/wall-frame";
import { wallpaperInk, wallpaperStyle } from "@/components/collection/wallpaper";
import { MotionPressable } from "@/components/motion-pressable";
import { ThemedText as Text } from "@/components/themed-text";
import { Colors, Gallery, Spacing } from "@/constants/theme";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { safeAreaBleed, useSafeAreaWidth } from "@/lib/ui/safe-area";
import { isLightWall, type Wallpaper } from "@/lib/wall/wall-layout";
import { fitWallFrame, wallFrameInset, type WallFrame as Frame } from "@/shared/wall/frames";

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
  frame?: Frame;
  /** Set while pressing an artwork selects it rather than opens it. */
  selected?: boolean;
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
  const outlineColor = isLightWall(wallpaper.color) ? Gallery.accent : Gallery.paper;
  const reduced = useReducedMotion();
  const selected = artworks.findIndex((artwork) => artwork.selected);
  const dragged = useRef(false);
  useEffect(() => {
    dragged.current = false;
    if (selected >= 0) list.current?.scrollToIndex({ index: selected, viewPosition: 0.5, animated: !reduced });
  }, [selected, reduced]);
  // A wide artwork stops short of the screen edge so the next one still peeks in.
  const maxWidth = Math.max(MIN_PIECE_WIDTH, width - 2 * (Spacing.content + inset) - 48);
  // The preview may select a crop beyond the measured cells. Include the padding and gaps in its offset.
  const layouts = inset ? previewLayouts(artworks, maxWidth) : undefined;
  return (
    <View style={[wallpaperStyle(wallpaper), band.style]}>
      <FlatList
        ref={list}
        testID="art-band"
        onContentSizeChange={() => {
          // Photos can change width as they load. Leave the row alone once a drag takes over.
          if (selected >= 0 && !dragged.current) {
            list.current?.scrollToIndex({ index: selected, viewPosition: 0.5, animated: false });
          }
          // A wide row can take several pages to reach the saved position.
          if (restoring.current > 0) list.current?.scrollToOffset({ offset: restoring.current, animated: false });
        }}
        onScrollBeginDrag={() => {
          dragged.current = true;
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
        getItemLayout={layouts && ((_, index) => layouts[index])}
        onEndReached={onEndReached}
        onEndReachedThreshold={0.5}
        ListFooterComponent={footer}
        ListFooterComponentStyle={styles.footer}
        renderItem={({ item }) => (
          <BandPiece
            artwork={item}
            maxWidth={maxWidth}
            labelColor={inset ? undefined : labelColor}
            outlineColor={outlineColor}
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

function pictureSize({ aspect, frame }: BandArtwork, maxWidth: number, height: number) {
  const ratio = aspect && Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const framed = frame && fitWallFrame(frame, ratio, { width: maxWidth, height });
  const inset = framed ? wallFrameInset(frame, framed.width) * 2 : 0;
  const width = framed?.width ?? Math.min(height * ratio, maxWidth);
  const size = framed
    ? { width: framed.width - inset, height: framed.height - inset }
    : { width, height: width / ratio };
  return { framed, inset, size, width: Math.max(width, MIN_PIECE_WIDTH) };
}

function previewLayouts(artworks: BandArtwork[], maxWidth: number) {
  let offset: number = styles.preview.padding;
  return artworks.map((artwork, index) => {
    const { width: length } = pictureSize(artwork, maxWidth, PREVIEW_HEIGHT);
    const layout = { index, length, offset };
    offset += length + styles.preview.gap;
    return layout;
  });
}

function BandPiece({
  artwork,
  maxWidth,
  labelColor,
  outlineColor,
}: {
  artwork: BandArtwork;
  maxWidth: number;
  labelColor?: string;
  outlineColor: string;
}) {
  const { title, onPress, selected, photoCount = 1 } = artwork;
  const artist = artwork.artist || "Artist unknown";
  const photos = photoCount > 1 ? `, ${photoCount} photos` : "";
  const height = labelColor ? ART_HEIGHT : PREVIEW_HEIGHT;
  const { frame } = artwork;
  const { framed, inset, size, width } = pictureSize(artwork, maxWidth, height);
  const style = { width };
  const content = (
    <>
      <View style={{ height, justifyContent: "center" }}>
        <View style={[framed ?? [styles.print, size], selected && [styles.selected, { outlineColor }]]}>
          {framed && frame ? (
            <WallFrame frame={frame} {...framed}>
              {artwork.renderImage(size)}
            </WallFrame>
          ) : (
            artwork.renderImage(size)
          )}
          {photoCount > 1 && (
            <View style={[styles.stack, { top: inset / 2 + 6, right: inset / 2 + 6 }]}>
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
      accessibilityLabel={selected === undefined ? `View ${title}${photos}` : `${title}${photos}`}
      accessibilityState={{ selected }}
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
  print: {
    boxShadow: [
      { offsetX: 1, offsetY: 2, blurRadius: 2, color: "rgba(27,20,12,0.22)" },
      { offsetX: 2, offsetY: 5, blurRadius: 7, color: "rgba(27,20,12,0.18)" },
    ],
  },
  selected: { outlineWidth: 2, outlineOffset: 3 },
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
