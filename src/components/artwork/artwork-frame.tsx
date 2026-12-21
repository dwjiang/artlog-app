import { Image, type ImageProps } from "expo-image";
import { useState, type ReactNode } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";

import { ImagePlaceholder } from "@/components/image-placeholder";
import { ImageSkeleton } from "@/components/loading-skeleton";
import { ThemedText } from "@/components/themed-text";
import { PaperShadow, Spacing } from "@/constants/theme";

// A picture drawn before opens at its shape when a page mounts it again (the scan result replacing its loading view);
// otherwise the new frame starts at full height and jumps when the picture reports its size.
const knownShapes = new Map<string, number>();

function rememberShape(uri: string, aspectRatio: number) {
  knownShapes.delete(uri);
  knownShapes.set(uri, aspectRatio);
  if (knownShapes.size > 100) knownShapes.delete(knownShapes.keys().next().value!);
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
  onError?: (message?: string) => void;
  caption?: ReactNode;
  children?: ReactNode;
}) {
  const frameHeight = useArtworkFrameHeight();
  const maxHeight = Math.min(frameHeight, heightCap ?? frameHeight);
  const [failedUri, setFailedUri] = useState<string>();
  const [shape, setShape] = useState<{ uri: string; aspectRatio: number }>();
  const available = !!uri && failedUri !== uri;
  // Until the picture reports its size the frame keeps its full height, so a slow load doesn't push the page down.
  const aspectRatio = available ? (shape?.uri === uri ? shape.aspectRatio : knownShapes.get(uri)) : undefined;
  return (
    <>
      {available && caption}
      <View
        style={[
          styles.frame,
          aspectRatio
            ? { aspectRatio, maxHeight, maxWidth: maxHeight * aspectRatio, ...PaperShadow }
            : { height: maxHeight },
        ]}
      >
        {available ? (
          <Image
            cachePolicy={cachePolicy}
            source={uri}
            contentFit="contain"
            accessibilityLabel={accessibilityLabel}
            style={styles.photo}
            onLoad={({ source }) => {
              if (source.width <= 0 || source.height <= 0) return;
              const loaded = source.width / source.height;
              rememberShape(uri, loaded);
              setShape({ uri, aspectRatio: loaded });
            }}
            onError={(event) => {
              onError?.(event?.error);
              setFailedUri(uri);
            }}
          />
        ) : loading ? (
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
        )}
        {available && children}
      </View>
    </>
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
