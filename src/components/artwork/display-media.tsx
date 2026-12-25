import type { FunctionReturnType } from "convex/server";
import { Image } from "expo-image";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import { ImagePlaceholder } from "@/components/image-placeholder";
import { ImageSkeleton } from "@/components/loading-skeleton";
import { isImageConnectionError } from "@/lib/image-load-error";
import { reportError } from "@/lib/observability";
import { askWhenConnected, connectionWorks } from "@/lib/picture-retry";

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
  /** The picture is unavailable. A lost connection is not reported here: the picture asks again by itself. */
  onError?: () => void;
};

export function DisplayMedia(props: Props) {
  const { media, token, feedSize } = props;
  let uri: string | undefined;
  if (media.kind === "catalog") {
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
      if (reference.variant) {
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
  onError,
}: Props & { uri?: string }) {
  const [state, setState] = useState<"loading" | "loaded" | "disconnected" | "failed">("loading");
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    if (state !== "disconnected") return;
    return askWhenConnected(() => {
      setRetrying(true);
      setState("loading");
    }, retrying);
  }, [state, retrying]);
  const validDimensions =
    Number.isFinite(media.width) && Number.isFinite(media.height) && media.width > 0 && media.height > 0;
  const missing = !uri || state === "failed" || !validDimensions;
  const size = {
    width,
    height: height ?? (missing ? width : (width * media.height) / media.width),
  };
  const placeholder = { subject: "artwork", seed: title, label: `${label}: image unavailable` } as const;
  if (missing) return <ImagePlaceholder {...placeholder} style={size} />;
  // The placeholder stays through every retry, so an outage does not flicker.
  const unavailable = state === "disconnected" || (state === "loading" && retrying);
  return (
    <View style={size}>
      {/* A native image without its picture loads again on any prop change, so none is mounted while this one waits. */}
      {state !== "disconnected" && (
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
          // A shared visit photo, like its feed copy and its crop, never changes under its URL, so it persists and the feed reopens
          // without downloading it again. Derivatives can be replaced under the same URL and wall photos stay off disk;
          // RAM still lets the wall→detail push reuse their bytes. Sign-out clears both caches.
          cachePolicy={
            media.kind === "catalog" || (media.kind === "photo" && media.reference.kind === "sharedVisit")
              ? "memory-disk"
              : "memory"
          }
          recyclingKey={uri}
          onLoad={() => {
            if (retrying) connectionWorks();
            setRetrying(false);
            setState("loaded");
          }}
          onError={(event) => {
            if (isImageConnectionError(event?.error)) {
              setState("disconnected");
              return;
            }
            if (retrying) connectionWorks();
            reportError(new Error(event?.error || "Artwork image could not load"), "media.display", {
              level: "warning",
              data: { kind: media.kind },
            });
            setState("failed");
            onError?.();
          }}
        />
      )}
      {unavailable ? (
        <ImagePlaceholder {...placeholder} style={StyleSheet.absoluteFill} />
      ) : (
        state === "loading" && <ImageSkeleton label={`Loading image: ${label}`} style={StyleSheet.absoluteFill} />
      )}
    </View>
  );
}
