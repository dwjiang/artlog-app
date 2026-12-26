import { useConvex } from "convex/react";
import { memo, useState } from "react";
import { ScrollView, View } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery } from "@/constants/theme";
import { listSavedWorks } from "@/db/repos/saved-works";
import type { SavedWork } from "@/db/schema";
import { useLiveQuery } from "@/db/use-live-query";
import { captureOwner, useLocalOwner } from "@/lib/account/owner-store";
import { reportWhenOnline } from "@/lib/audio/narration-diagnostics";
import { offeredGuide, rememberedGuide, rememberGuide } from "@/lib/audio/remembered-guide";
import { useListeningTracks } from "@/lib/audio/use-listening";
import { artistLine } from "@/lib/catalog/artist-line";
import { captureFileUri } from "@/lib/files/photos";
import { reportError } from "@/lib/observability";
import { playLightHaptic } from "@/lib/ui/haptics";
import { showErrorToast } from "@/lib/ui/toast";
import { useServerUnreachable } from "@/lib/use-server-unreachable";
import { TimeoutError, withTimeout } from "@/lib/with-timeout";

import { api } from "../../../convex/_generated/api";
import { ArtworkThumbnail } from "./artwork-thumbnail";

const NARRATION_LOOKUP_TIMEOUT_MS = 15_000;

// The player around this list re-renders with every playback position, and a render here draws every saved work.
export const AddSavedWorks = memo(function AddSavedWorks() {
  const owner = useLocalOwner();
  const { data, updatedAt, error: loadError } = useLiveQuery(listSavedWorks(owner), [owner]);
  const works = data.filter((work) => work.owner === owner);
  const client = useConvex();
  const serverUnreachable = useServerUnreachable();
  const audio = useListeningTracks();
  const [pending, setPending] = useState<string>();
  const add = async (work: SavedWork, unreachable = serverUnreachable) => {
    const { artworkId } = work;
    if (!artworkId || pending) return;
    const scope = captureOwner();
    setPending(work.localId);
    // A lookup for a replaced owner ends silently, as does one that Stop Listening outran: the queue is empty, and a
    // work added now would start behind the next guide.
    const wanted = () => scope.isOwnerCurrent() && !!audio.controller.snapshot().current;
    // Every outcome leaves pending, so no lookup keeps the list disabled.
    const settle = (message?: string, onRetry?: () => void) => {
      setPending(undefined);
      if (message && wanted()) showErrorToast(message, onRetry);
    };
    try {
      let guide = unreachable ? rememberedGuide(artworkId) : undefined;
      let thumbnailUrl: string | undefined;
      if (!guide) {
        // Offline, a one-shot Convex query waits for the socket to reconnect instead of failing.
        const enriched = await withTimeout(
          client.query(api.artworks.enrichment, { artworkId }),
          NARRATION_LOOKUP_TIMEOUT_MS,
          "Narration lookup timed out",
        );
        guide = offeredGuide(enriched);
        thumbnailUrl = enriched?.thumbnailUrl;
        rememberGuide(artworkId, guide);
      }
      if (!wanted()) {
        settle();
        return;
      }
      if (!guide) {
        settle(`Narration isn’t available for ${work.title} yet.`);
        return;
      }
      playLightHaptic();
      audio.controller.enqueue({
        work: {
          artworkId,
          title: work.title,
          artist: work.artist,
          date: work.date || undefined,
          savedId: work.localId,
          imageUri: work.cropPath ? captureFileUri(work.cropPath) : thumbnailUrl,
          ...guide,
        },
      });
      settle();
    } catch (cause) {
      const operation = "narration.queue.lookup";
      const data = { artworkId };
      if (cause instanceof TimeoutError) {
        void reportWhenOnline(cause.message, operation, data);
        settle("Couldn’t load narration. Check your connection and try again.", () => void add(work, true));
      } else {
        reportError(cause, operation, { data });
        settle("Narration is unavailable right now.", () => void add(work));
      }
    }
  };
  return (
    <ScrollView contentContainerStyle={{ padding: 24, gap: 12 }}>
      {works.length === 0 && (
        <Text themeColor="textSecondary">
          {loadError
            ? "Saved artworks couldn’t load."
            : !updatedAt
              ? "Loading saved artworks…"
              : "Save an artwork to add it here."}
        </Text>
      )}
      {works.map((work) => {
        const current = audio.current?.work.artworkId === work.artworkId;
        const queued = audio.queue.some((track) => track.work.artworkId === work.artworkId);
        return (
          <View
            key={work.localId}
            style={{
              flexDirection: "row",
              gap: 12,
              alignItems: "center",
              paddingVertical: 12,
              borderBottomWidth: 0.5,
              borderColor: Gallery.softBorder,
            }}
          >
            <ArtworkThumbnail
              uri={work.cropPath ? captureFileUri(work.cropPath) : undefined}
              title={work.title}
              size={44}
            />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 14, fontWeight: "600" }}>{work.title}</Text>
              <Text variant="metadata" themeColor="textSecondary">
                {artistLine(work.artist, work.date)}
              </Text>
              {!work.artworkId && (
                <Text variant="metadata" themeColor="textSecondary">
                  Identify this work to listen.
                </Text>
              )}
            </View>
            <GalleryButton
              label={current ? "Current" : queued ? "Queued" : "Add"}
              disabled={current || queued || !!pending || !work.artworkId}
              busy={pending === work.localId}
              busyLabel="Loading narration…"
              onPress={() => void add(work)}
            />
          </View>
        );
      })}
    </ScrollView>
  );
});
