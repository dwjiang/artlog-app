import type { FunctionReturnType } from "convex/server";
import { Image } from "expo-image";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { ImagePlaceholder } from "@/components/image-placeholder";
import { ImageSkeleton } from "@/components/loading-skeleton";
import { reportError } from "@/lib/observability";

import type { api } from "../../../convex/_generated/api";

type Media = NonNullable<FunctionReturnType<typeof api.walls.getArtwork>>["artwork"]["media"];
type Props = {
  media: Media;
  label: string;
  /** Stable across photos and thumbnails when the accessibility label includes a position. */
  title?: string;
  width: number;
  height?: number;
  token?: string | null;
  /** Thumbnails fill their square; full views show the whole artwork. */
  fit?: "contain" | "cover";
  /** Small views ask for a shared visit photo's feed-sized copy when it has one. */
  feedSize?: boolean;
};

export function DisplayMedia(props: Props) {
  const { media, token, feedSize } = props;
  let uri: string | undefined;
  if (media.kind === "catalog" || (media.kind === "photo" && media.url)) {
    uri = media.url;
  } else if (media.kind === "derivative" || media.kind === "photo") {
    const site = process.env.EXPO_PUBLIC_CONVEX_SITE_URL;
    if (site) {
      const url = new URL("/display-media", site);
      const { reference } = media;
      url.searchParams.set("kind", reference.kind);
      url.searchParams.set("itemId", reference.itemId);
      if (reference.kind === "sharedVisit") {
        url.searchParams.set("postId", reference.postId);
      }
      if (reference.photoLocalId) {
        url.searchParams.set("photoLocalId", reference.photoLocalId);
      }
      if (feedSize && media.kind === "photo" && media.feedSize) {
        url.searchParams.set("size", "feed");
      }
      if (reference.kind === "wallItem" && reference.variant) {
        url.searchParams.set("variant", reference.variant);
        if (reference.cropRevision !== undefined) {
          url.searchParams.set("cropRevision", String(reference.cropRevision));
        }
      }
      uri = url.href;
    }
  }
  return <MediaImage key={`${uri ?? "missing"}:${token ?? ""}`} {...props} uri={uri} />;
}

function MediaImage({
  media,
  label,
  title = label,
  width,
  height,
  token,
  uri,
  fit = "contain",
}: Props & { uri?: string }) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const validDimensions =
    Number.isFinite(media.width) && Number.isFinite(media.height) && media.width > 0 && media.height > 0;
  const missing = !uri || failed || !validDimensions;
  const size = {
    width,
    height: height ?? (missing ? width : (width * media.height) / media.width),
  };
  if (missing) {
    return <ImagePlaceholder subject="artwork" seed={title} label={`${label}: image unavailable`} style={size} />;
  }
  return (
    <View style={size}>
      <Image
        accessible
        accessibilityLabel={label}
        source={{
          uri,
          ...((media.kind === "derivative" || media.kind === "photo") && media.reference.kind !== "wallItem" && token
            ? { headers: { Authorization: `Bearer ${token}` } }
            : {}),
        }}
        style={size}
        contentFit={fit}
        // A shared visit photo, like its feed copy, and a wall photo's CDN copy never change under their URLs, so they
        // persist and screens reopen without downloading them again. Derivatives can be replaced under the same URL and
        // wall photos without a CDN copy stay off disk; RAM still lets the wall→detail push reuse their bytes. Sign-out
        // clears both caches.
        cachePolicy={
          media.kind === "catalog"
          || (media.kind === "photo" && (!!media.url || media.reference.kind === "sharedVisit"))
            ? "memory-disk"
            : "memory"
        }
        recyclingKey={uri}
        onLoad={() => setLoaded(true)}
        onError={(event) => {
          reportError(new Error(event?.error || "Artwork image could not load"), "media.display", {
            level: "warning",
            data: { kind: media.kind },
          });
          setFailed(true);
        }}
      />
      {!loaded && <ImageSkeleton label={`Loading image: ${label}`} style={StyleSheet.absoluteFill} />}
    </View>
  );
}
