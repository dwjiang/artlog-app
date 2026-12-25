import { Image, type ImageProps } from "expo-image";
import { useState, type ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { Gallery, Motion } from "@/constants/theme";
import type { PixelSize } from "@/lib/files/image-header";
import { reportImageLoadError } from "@/lib/image-load-error";
import { drawnPhotoProps } from "@/lib/ui/drawn-photo";
import { knownImageSize } from "@/lib/ui/image-sizes";

import { ImageSkeleton } from "./loading-skeleton";

type Props = Pick<ImageProps, "contentPosition" | "onLoad" | "onDisplay" | "onError"> & {
  uri: string;
  label: string;
  /** Drawn in place of the default unavailable view when the image fails. */
  fallback?: ReactNode;
} & (
    | { thumbnail?: false; contentFit?: ImageProps["contentFit"]; style: StyleProp<ViewStyle> }
    /** Decodes a photo on this iPhone at the size of a slot that keeps its size, not at the file's. */
    | { thumbnail: true; contentFit?: "cover" | "contain"; style: PixelSize }
  );

export function LoadingImage(props: Props) {
  return <ImageContent key={props.uri} {...props} />;
}

function ImageContent(props: Props) {
  const { uri, label, style, contentFit = "cover", contentPosition, onLoad, onDisplay, onError, fallback } = props;
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const photo = props.thumbnail ? knownImageSize(uri) : undefined;
  return (
    <View style={[{ overflow: "hidden" }, style]}>
      {state === "failed" ? (
        (fallback ?? (
          <View
            accessible
            accessibilityRole="image"
            accessibilityLabel={`${label}: image unavailable`}
            style={[
              StyleSheet.absoluteFill,
              {
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: Gallery.fill,
              },
            ]}
          >
            <Image source="sf:photo" accessible={false} tintColor={Gallery.muted} style={{ width: 24, height: 24 }} />
          </View>
        ))
      ) : (
        <Image
          source={uri}
          cachePolicy={uri.startsWith("file:") ? "memory" : "disk"}
          accessibilityLabel={label}
          contentFit={contentFit}
          contentPosition={contentPosition}
          transition={{ duration: Motion.state, effect: "cross-dissolve" }}
          style={StyleSheet.absoluteFill}
          {...(props.thumbnail && photo && drawnPhotoProps(photo, props.style, props.contentFit ?? "cover"))}
          onLoad={(event) => {
            setState("ready");
            onLoad?.(event);
          }}
          onDisplay={onDisplay}
          onError={(event) => {
            reportImageLoadError(uri, event?.error);
            setState("failed");
            onError?.(event);
          }}
        />
      )}
      {state === "loading" && <ImageSkeleton label={`Loading image: ${label}`} style={StyleSheet.absoluteFill} />}
    </View>
  );
}
