import { useEffect, useRef, type ReactNode } from "react";
import { ScrollView, StyleSheet, View, type ScrollViewInstance } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { WallFrame } from "@/components/collection/wall-frame";
import { MotionPressable } from "@/components/motion-pressable";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, PanelLayout, PaperShadow, Spacing } from "@/constants/theme";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { useSafeAreaWidth } from "@/lib/ui/safe-area";
import { fitWallFrame, wallFrameInset, type WallFrame as Frame } from "@/shared/wall/frames";

import { useArtworkFrameHeight } from "./artwork-frame";

type Photo = { id: string; label: string; width?: number; height?: number; frame?: Frame };

function aspectOf(photo?: Photo) {
  const ratio = photo?.width && photo.height ? photo.width / photo.height : 0;
  return Number.isFinite(ratio) && ratio > 0 ? ratio : undefined;
}

export function PhotoGallery<T extends Photo>({
  photos,
  page,
  onPageChange,
  renderPhoto,
  wrapPhoto,
  renderThumbnail,
  onAddPhotos,
}: {
  photos: T[];
  page: number;
  onPageChange: (page: number) => void;
  renderPhoto: (photo: T, index: number, size: { width: number; height: number }) => ReactNode;
  wrapPhoto?: (photo: T, index: number, picture: ReactNode) => ReactNode;
  renderThumbnail: (photo: T, index: number) => ReactNode;
  onAddPhotos?: () => void;
}) {
  const maxHeight = useArtworkFrameHeight();
  const width = useSafeAreaWidth();
  const gallery = useRef<ScrollViewInstance>(null);
  const filmstrip = useRef<ScrollViewInstance>(null);
  const reduceMotion = useReducedMotion();
  const selected = Math.max(0, Math.min(photos.length - 1, page));
  const current = photos[selected];
  const aspectRatio = aspectOf(current);
  const imageWidth = width - 2 * Spacing.content;
  const imageHeight = !aspectRatio
    ? maxHeight
    : current.frame
      ? fitWallFrame(current.frame, aspectRatio, { width: imageWidth, height: maxHeight }).height
      : Math.min(imageWidth / aspectRatio, maxHeight);
  const filmstripOffset = Math.max(0, selected * 48 - (imageWidth - 44) / 2);
  const pageHeight = wrapPhoto ? Math.max(imageHeight, 60) : imageHeight;

  useEffect(() => {
    gallery.current?.scrollTo({ x: selected * width, animated: !reduceMotion });
    filmstrip.current?.scrollTo({ x: filmstripOffset, animated: !reduceMotion });
  }, [selected, width, filmstripOffset, reduceMotion]);

  return (
    <View style={styles.gallery}>
      <ScrollView
        ref={gallery}
        horizontal
        pagingEnabled
        directionalLockEnabled
        showsHorizontalScrollIndicator={false}
        accessibilityLabel="Artwork photos"
        onContentSizeChange={() => gallery.current?.scrollTo({ x: selected * width, animated: false })}
        onMomentumScrollEnd={({ nativeEvent }) =>
          onPageChange(Math.max(0, Math.min(photos.length - 1, Math.round(nativeEvent.contentOffset.x / width))))
        }
        style={{ height: pageHeight, overflow: "visible" }}
      >
        {photos.map((photo, index) => {
          const ratio = aspectOf(photo);
          let picture: ReactNode;
          if (photo.frame && ratio) {
            const framed = fitWallFrame(photo.frame, ratio, { width: imageWidth, height: imageHeight });
            const inset = wallFrameInset(photo.frame, framed.width);
            picture = (
              <WallFrame frame={photo.frame} {...framed}>
                {renderPhoto(photo, index, { width: framed.width - inset * 2, height: framed.height - inset * 2 })}
              </WallFrame>
            );
          } else {
            const size = {
              width: ratio ? Math.min(imageWidth, imageHeight * ratio) : imageWidth,
              height: ratio ? Math.min(imageHeight, imageWidth / ratio) : imageHeight,
            };
            picture = <View style={[size, !!ratio && PaperShadow]}>{renderPhoto(photo, index, size)}</View>;
          }
          return (
            <View key={photo.id} style={[styles.page, { width, height: pageHeight }]}>
              {wrapPhoto ? wrapPhoto(photo, index, picture) : picture}
            </View>
          );
        })}
      </ScrollView>
      {(photos.length > 1 || onAddPhotos) && (
        <View style={styles.controls}>
          <ScrollView
            ref={filmstrip}
            horizontal
            showsHorizontalScrollIndicator={false}
            accessibilityLabel="Photo thumbnails"
            contentContainerStyle={styles.filmstrip}
            onContentSizeChange={() => filmstrip.current?.scrollTo({ x: filmstripOffset, animated: false })}
          >
            {photos.map((photo, index) => (
              <MotionPressable
                key={photo.id}
                accessibilityRole="button"
                accessibilityLabel={`Show ${photo.label}`}
                accessibilityValue={{ text: `${index + 1} of ${photos.length}` }}
                accessibilityState={{ selected: index === selected }}
                onPress={() => onPageChange(index)}
                style={[styles.thumbnail, index === selected && styles.selectedThumbnail]}
              >
                <View pointerEvents="none" accessible={false} accessibilityElementsHidden style={styles.thumbnailImage}>
                  {renderThumbnail(photo, index)}
                </View>
              </MotionPressable>
            ))}
            {onAddPhotos && (
              <View style={styles.addPhoto}>
                <GalleryButton
                  label="Add photos"
                  icon="plus"
                  iconOnly
                  fullWidth={false}
                  minHeight={52}
                  onPress={onAddPhotos}
                />
              </View>
            )}
          </ScrollView>
          {photos.length > 1 && (
            <Text accessibilityLiveRegion="polite" style={styles.counter}>
              {selected + 1} / {photos.length}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  // Leave room for the print shadow above and below, but clip adjacent photos at the landscape safe area.
  gallery: {
    marginHorizontal: -PanelLayout.paddingHorizontal,
    paddingVertical: Spacing.three,
    marginVertical: -Spacing.three,
    overflow: "hidden",
    pointerEvents: "box-none",
    gap: Spacing.three,
  },
  page: { justifyContent: "center", alignItems: "center" },
  controls: { gap: 4, paddingHorizontal: 20 },
  filmstrip: { flexGrow: 1, justifyContent: "center", gap: 4 },
  thumbnail: {
    width: 44,
    height: 52,
    padding: 2,
    borderWidth: 2,
    borderColor: "transparent",
    borderRadius: 4,
  },
  selectedThumbnail: { borderColor: Gallery.accent },
  thumbnailImage: { flex: 1, overflow: "hidden", borderRadius: 2 },
  addPhoto: { width: 44, marginLeft: 4, borderRadius: 12, backgroundColor: Gallery.surface },
  counter: { color: Gallery.muted, fontSize: 13, lineHeight: 18, textAlign: "center", fontVariant: ["tabular-nums"] },
});
