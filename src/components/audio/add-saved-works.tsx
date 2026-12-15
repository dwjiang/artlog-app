import { useConvex } from "convex/react";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { useState } from "react";
import { ScrollView, View } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery } from "@/constants/theme";
import { listSavedWorks } from "@/db/repos/saved-works";
import type { SavedWork } from "@/db/schema";
import { captureOwner, useLocalOwner } from "@/lib/account/owner-store";
import { useListening } from "@/lib/audio/use-listening";
import { artistLine } from "@/lib/catalog/artist-line";
import { captureFileUri } from "@/lib/files/photos";
import { playLightHaptic } from "@/lib/ui/haptics";

import { api } from "../../../convex/_generated/api";
import { ArtworkThumbnail } from "./artwork-thumbnail";

export function AddSavedWorks() {
  const owner = useLocalOwner();
  const { data, updatedAt, error: loadError } = useLiveQuery(listSavedWorks(owner), [owner]);
  const works = data.filter((work) => work.owner === owner && !work.deletedAt);
  const client = useConvex();
  const audio = useListening();
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<string>();
  async function add(work: SavedWork) {
    if (!work.artworkId || pending) return;
    const scope = captureOwner();
    setPending(work.localId);
    setError(undefined);
    try {
      const enriched = await client.query(api.artworks.enrichment, {
        artworkId: work.artworkId,
      });
      if (!scope.isOwnerCurrent()) return;
      if (!enriched?.narrationAvailable) {
        setError(`Narration isn’t available for ${work.title} yet.`);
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
    } catch {
      if (scope.isOwnerCurrent()) {
        setError("Couldn’t load narration. Check your connection and try again.");
      }
    } finally {
      if (scope.isOwnerCurrent()) setPending(undefined);
    }
  }
  return (
    <ScrollView contentContainerStyle={{ padding: 24, gap: 12 }}>
      {error && (
        <Text accessibilityRole="alert" style={{ color: Gallery.destructive }}>
          {error}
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
}
