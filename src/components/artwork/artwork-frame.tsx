import { Image, type ImageProps } from "expo-image";
import { useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Pressable, StyleSheet, View, useWindowDimensions, type PressableProps, type ViewInstance } from "react-native";

import { WallFrame } from "@/components/collection/wall-frame";
import { ImagePlaceholder } from "@/components/image-placeholder";
import { ImageSkeleton } from "@/components/loading-skeleton";
import { ThemedText } from "@/components/themed-text";
import { PaperShadow, Spacing } from "@/constants/theme";
import { knownImageSize, rememberImageSize } from "@/lib/ui/image-sizes";
import { fitWallFrame, type WallFrame as Frame } from "@/shared/wall/frames";

type WrapPhoto = (photo: ReactElement) => ReactElement;

export function PhotoButton(
  props: Pick<
    PressableProps,
    "accessibilityLabel" | "accessibilityActions" | "onAccessibilityAction" | "onPress" | "children"
  >,
) {
  return <Pressable accessibilityRole="button" style={styles.photoButton} {...props} />;
}

/**
 * An artwork's picture at the top of its page, as tall as the picture up to about a third of the screen, so the
 * title follows right under it. `children` are laid over the frame.
 */
export function ArtworkFrame({
  uri,
  title,
  loading = false,
  accessibilityLabel,
  unavailableText = "Photo unavailable",
  unavailableTitle,
  cachePolicy,
  maxHeight: heightCap,
  frame,
  wrapPhoto,
  onError,
  caption,
  children,
}: {
  uri?: string;
  /** The artwork's title, so its placeholder takes the color lists give it; else `unavailableTitle` or the label. */
  title?: string;
  loading?: boolean;
  accessibilityLabel: string;
  unavailableText?: string;
  /** Named under `unavailableText` when the picture is missing. */
  unavailableTitle?: string;
  cachePolicy?: ImageProps["cachePolicy"];
  /** A lower cap where two frames share the screen. */
  maxHeight?: number;
  /** Hangs the picture in this frame, once its shape is known. */
  frame?: Frame;
  wrapPhoto?: WrapPhoto;
  onError?: (message?: string) => void;
  caption?: ReactNode;
  children?: ReactNode;
}) {
  const frameHeight = useArtworkFrameHeight();
  const maxHeight = Math.min(frameHeight, heightCap ?? frameHeight);
  const [failedUri, setFailedUri] = useState<string>();
  const [loaded, setLoaded] = useState<{ uri: string; width: number; height: number }>();
  const available = !!uri && failedUri !== uri;
  // Until the picture's size is known the frame keeps its full height, so a slow load doesn't push the page down.
  const size = available ? (loaded?.uri === uri ? loaded : knownImageSize(uri)) : undefined;
  const aspectRatio = size && size.width / size.height;
  const picture = available && (
    <Image
      cachePolicy={cachePolicy}
      source={uri}
      contentFit="contain"
      accessibilityLabel={accessibilityLabel}
      style={styles.photo}
      onLoad={({ source: { width, height } }) => {
        if (width <= 0 || height <= 0) return;
        rememberImageSize(uri, { width, height });
        setLoaded({ uri, width, height });
      }}
      onError={(event) => {
        onError?.(event?.error);
        setFailedUri(uri);
      }}
    />
  );
  if (picture && frame && aspectRatio) {
    return (
      <>
        {caption}
        <FramedPicture frame={frame} aspectRatio={aspectRatio} maxHeight={maxHeight} wrapPhoto={wrapPhoto}>
          {picture}
          {children}
        </FramedPicture>
      </>
    );
  }
  const print = (
    <View
      style={[
        styles.frame,
        aspectRatio
          ? { aspectRatio, maxHeight, maxWidth: maxHeight * aspectRatio, ...PaperShadow }
          : { height: maxHeight },
      ]}
    >
      {picture
        || (loading ? (
          <ImageSkeleton style={{ width: "100%", height: "100%" }} />
        ) : (
          <ImagePlaceholder
            subject="artwork"
            seed={title ?? unavailableTitle ?? accessibilityLabel}
            style={styles.placeholder}
          >
            <ThemedText type="smallBold">{unavailableText}</ThemedText>
            {unavailableTitle && <ThemedText>{unavailableTitle}</ThemedText>}
          </ImagePlaceholder>
        ))}
      {available && children}
    </View>
  );
  return (
    <>
      {available && caption}
      {available && wrapPhoto ? wrapPhoto(print) : print}
    </>
  );
}

function FramedPicture({
  frame,
  aspectRatio,
  maxHeight,
  wrapPhoto,
  children,
}: {
  frame: Frame;
  aspectRatio: number;
  maxHeight: number;
  wrapPhoto?: WrapPhoto;
  children: ReactNode;
}) {
  const column = useRef<ViewInstance>(null);
  const [columnWidth, setColumnWidth] = useState(Infinity);
  // The frame draws its texture at a set size. Measuring here settles that size before the first paint.
  useLayoutEffect(() => {
    column.current?.measure((_x, _y, width) => setColumnWidth(width));
  }, []);
  const picture = (
    <WallFrame frame={frame} {...fitWallFrame(frame, aspectRatio, { width: columnWidth, height: maxHeight })}>
      {children}
    </WallFrame>
  );
  return (
    <View
      ref={column}
      collapsable={false}
      onLayout={({ nativeEvent }) => setColumnWidth(nativeEvent.layout.width)}
      style={styles.column}
    >
      {wrapPhoto ? wrapPhoto(picture) : picture}
    </View>
  );
}

/** The tallest an artwork page's picture grows, so the title stays close under it. */
export function useArtworkFrameHeight() {
  const { height, fontScale } = useWindowDimensions();
  return Math.min(360, height * (fontScale > 1.4 ? 0.25 : 0.325));
}

const styles = StyleSheet.create({
  // A tall picture narrows the frame to its own width; centering keeps it where the full-width frame drew it.
  frame: { width: "100%", alignSelf: "center", justifyContent: "center" },
  photo: { width: "100%", height: "100%" },
  photoButton: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  column: { alignItems: "center" },
  // Top-left, like a wall label, above the placeholder's centered symbol.
  placeholder: {
    position: "absolute",
    inset: 0,
    padding: 20,
    gap: Spacing.one,
    alignItems: "flex-start",
    justifyContent: "flex-start",
  },
});
