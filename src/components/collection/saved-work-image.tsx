import { Image } from "expo-image";
import { useNetworkState } from "expo-network";
import { useState } from "react";
import { StyleSheet, View, useWindowDimensions, type StyleProp, type ViewStyle } from "react-native";

import { ImagePlaceholder } from "@/components/image-placeholder";
import { ImageSkeleton } from "@/components/loading-skeleton";
import { ThemedText } from "@/components/themed-text";
import { Gallery, Spacing } from "@/constants/theme";
import { useCropDownloadFailed } from "@/lib/account/crop-download-failures";
import type { PixelSize } from "@/lib/files/image-header";
import { captureFileUri } from "@/lib/files/photos";
import { isOffline } from "@/lib/network-state";
import { reportError } from "@/lib/observability";
import { drawnPhotoProps } from "@/lib/ui/drawn-photo";
import { knownImageSize } from "@/lib/ui/image-sizes";

type Props = {
  path: string | null;
  title: string;
  contain?: boolean;
  /** The server crop this phone is still downloading. */
  syncing?: string | false | null;
  blurRadius?: number;
  onLoad?: (size: { width: number; height: number }) => void;
  onError?: () => void;
} & (
  | { thumbnail?: false; style: StyleProp<ViewStyle> }
  /** Decodes a whole photo at the size of a slot that keeps its size, not at the file's. `onLoad` reports that size. */
  | { thumbnail: true; style: PixelSize }
);

export function SavedWorkImage(props: Props) {
  const { path, title, style, contain = false, syncing, blurRadius, onLoad, onError } = props;
  const downloadFailed = useCropDownloadFailed((!path && syncing) || null);
  const [failedPath, setFailedPath] = useState<string>();
  const [loadedPath, setLoadedPath] = useState<string>();
  const [size, setSize] = useState<{ width: number; height: number }>();
  const { fontScale } = useWindowDimensions();
  const frame = StyleSheet.flatten(style as StyleProp<ViewStyle>);
  const width = size?.width ?? (typeof frame?.width === "number" ? frame.width : 0);
  const height =
    size?.height
    ?? (typeof frame?.height === "number"
      ? frame.height
      : typeof frame?.aspectRatio === "number"
        ? width / frame.aspectRatio
        : 0);
  const uri = path ? captureFileUri(path) : undefined;
  const photo = uri && props.thumbnail ? knownImageSize(uri) : undefined;
  const compact = width < 120 * fontScale || height < 96 * fontScale;
  return (
    <View
      style={[styles.container, style]}
      onLayout={({ nativeEvent }) => {
        const { width, height } = nativeEvent.layout;
        setSize((previous) => (previous?.width === width && previous.height === height ? previous : { width, height }));
      }}
    >
      {path && failedPath !== path ? (
        <Image
          cachePolicy="memory"
          source={uri}
          contentFit={contain ? "contain" : "cover"}
          blurRadius={blurRadius}
          onLoad={({ source }) => {
            setLoadedPath(path);
            if (source.width > 0 && source.height > 0) onLoad?.(source);
          }}
          onError={(event) => {
            reportError(new Error(event?.error || "Saved artwork photo could not load"), "collection.photo.load", {
              level: "warning",
            });
            setFailedPath(path);
            onError?.();
          }}
          accessibilityLabel={`Your photo of ${title}`}
          style={StyleSheet.absoluteFill}
          {...(props.thumbnail && photo && drawnPhotoProps(photo, props.style, contain ? "contain" : "cover"))}
        />
      ) : !path && syncing && !downloadFailed ? (
        <PhotoDownload title={title} compact={compact} />
      ) : !path && !downloadFailed ? (
        <ImagePlaceholder subject="artwork" seed={title} label={`${title}: no photo`} style={StyleSheet.absoluteFill} />
      ) : (
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel={`${title}: image unavailable`}
          style={[StyleSheet.absoluteFill, styles.placeholder, compact && { padding: 0 }]}
        >
          <Image
            source="sf:photo"
            accessible={false}
            tintColor={Gallery.muted}
            style={{ width: compact ? 18 : 28, height: compact ? 18 : 28 }}
          />
          {!compact && (
            <ThemedText
              accessible={false}
              variant="metadata"
              themeColor="textSecondary"
              style={{ textAlign: "center" }}
            >
              Image unavailable
            </ThemedText>
          )}
        </View>
      )}
      {path && failedPath !== path && loadedPath !== path && (
        <ImageSkeleton label={`Loading photo: ${title}`} style={StyleSheet.absoluteFill} />
      )}
    </View>
  );
}

function PhotoDownload({ title, compact }: { title: string; compact: boolean }) {
  const network = useNetworkState();
  if (isOffline(network)) {
    return (
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={`${title}: photo waiting for connection`}
        style={[StyleSheet.absoluteFill, styles.placeholder]}
      >
        <Image source="sf:wifi.slash" accessible={false} tintColor={Gallery.muted} style={{ width: 24, height: 24 }} />
        {!compact && (
          <ThemedText variant="metadata" themeColor="textSecondary">
            Photo available when online
          </ThemedText>
        )}
      </View>
    );
  }
  return <ImageSkeleton label={`Downloading photo: ${title}`} style={StyleSheet.absoluteFill} />;
}

const styles = StyleSheet.create({
  container: {
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 2,
  },
  placeholder: {
    alignItems: "center",
    justifyContent: "center",
    gap: Spacing.two,
    padding: Spacing.two,
    backgroundColor: Gallery.fill,
  },
});
