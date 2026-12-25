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
import { useListeningTracks } from "@/lib/audio/use-listening";
import { artistLine } from "@/lib/catalog/artist-line";
import { captureFileUri } from "@/lib/files/photos";
import { reportError } from "@/lib/observability";
import { playLightHaptic } from "@/lib/ui/haptics";
import { TimeoutError, withTimeout } from "@/lib/with-timeout";

import { api } from "../../../convex/_generated/api";
import { ArtworkThumbnail } from "./artwork-thumbnail";

const NARRATION_LOOKUP_TIMEOUT_MS = 15_000;
type AddRequest = { status: "idle" } | { status: "pending"; localId: string } | { status: "error"; message: string };

// The player around this list re-renders with every playback position, and a render here draws every saved work.
export const AddSavedWorks = memo(function AddSavedWorks() {
  const owner = useLocalOwner();
  const { data, updatedAt, error: loadError } = useLiveQuery(listSavedWorks(owner), [owner]);
  const works = data.filter((work) => work.owner === owner && !work.deletedAt);
  const client = useConvex();
  const audio = useListeningTracks();
  const [request, setRequest] = useState<AddRequest>({ status: "idle" });
  const pending = request.status === "pending" ? request.localId : undefined;
  const add = async (work: SavedWork) => {
    if (!work.artworkId || pending) return;
    const scope = captureOwner();
    setRequest({ status: "pending", localId: work.localId });
    // Every outcome leaves pending, so no lookup keeps the list disabled; one for a replaced owner ends silently.
    const settle = (message?: string) =>
      setRequest(message && scope.isOwnerCurrent() ? { status: "error", message } : { status: "idle" });
    try {
      // Offline, a one-shot Convex query waits for the socket to reconnect instead of failing.
      const enriched = await withTimeout(
        client.query(api.artworks.enrichment, { artworkId: work.artworkId }),
        NARRATION_LOOKUP_TIMEOUT_MS,
        "Narration lookup timed out",
      );
      // Stop Listening empties the queue; a work added after it would start behind the next guide.
      if (!scope.isOwnerCurrent() || !audio.controller.snapshot().current) {
        settle();
        return;
      }
      if (!enriched?.narrationAvailable) {
        settle(`Narration isn’t available for ${work.title} yet.`);
        return;
      }
      playLightHaptic();
      audio.controller.enqueue({
        work: {
          artworkId: work.artworkId,
          title: work.title,
          artist: work.artist,
          date: work.date || undefined,
          savedId: work.localId,
          imageUri: work.cropPath ? captureFileUri(work.cropPath) : enriched.thumbnailUrl,
          facts: enriched.narrationFacts ?? [],
          researchUpdatedAt: enriched.narrationResearchUpdatedAt,
          opening: enriched.narrationOpening,
          renderId: enriched.narrationRenderId,
        },
      });
      settle();
    } catch (cause) {
      const operation = "narration.queue.lookup";
      const data = { artworkId: work.artworkId };
      if (cause instanceof TimeoutError) {
        void reportWhenOnline(cause.message, operation, data);
        settle("Couldn’t load narration. Check your connection and try again.");
      } else {
        reportError(cause, operation, { data });
        settle("Narration is unavailable right now.");
      }
    }
  };
  return (
    <ScrollView contentContainerStyle={{ padding: 24, gap: 12 }}>
      {request.status === "error" && (
        <Text accessibilityRole="alert" style={{ color: Gallery.destructive }}>
          {request.message}
        </Text>
      )}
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
            <ArtworkThumbnail uri={work.cropPath ? captureFileUri(work.cropPath) : undefined} title={work.title} />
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
