import { Host, Switch } from "@expo/ui";
import { randomUUID } from "expo-crypto";
import { Image } from "expo-image";
import { useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";

import { ListenActions } from "@/components/audio/listen-actions";
import { MotionPressable } from "@/components/motion-pressable";
import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, GroupedPanel, PanelLayout, Spacing } from "@/constants/theme";
import { firstWallPhotoId } from "@/db/repos/artwork-album";
import type { SavedWork } from "@/db/schema";
import { useScrollTitle } from "@/hooks/use-scroll-title";
import { captureFileUri } from "@/lib/files/photos";
import { canHangArtwork } from "@/lib/wall/artwork-library";
import { useCollectionWall } from "@/lib/wall/use-collection-wall";
import { useWallFocusRefresh } from "@/lib/wall/use-wall-focus-refresh";
import { useWallSave } from "@/lib/wall/use-wall-save";
import { layerByOrder, nextWallLayout } from "@/lib/wall/wall-layout";
import { LIMITS } from "@/shared/journal/limits";
import { savedFrame } from "@/shared/wall/starting-frame";

import { ArtworkAlbum } from "./artwork-album";
import { ArtworkEncounterList, useArtworkEncounters } from "./artwork-encounters";
import { ArtworkEnrichment, ScanEnrichment } from "./artwork-enrichment";
import { GalleryButton } from "./gallery-button";
import { SavedWorkQuery } from "./saved-work-query";
import { SavedWorkToolbar } from "./saved-work-toolbar";
import { WallSaveStatus } from "./wall-save-status";

export type SavedWorkScreenProps = {
  savedId: string;
  visitId?: string;
  photoId?: string;
};
export function SavedWorkScreen({ savedId, visitId, photoId }: SavedWorkScreenProps) {
  return (
    <SavedWorkQuery savedId={savedId} toolbar={<SavedWorkToolbar />}>
      {(work, works) => (
        <SavedArtwork
          key={`${visitId ?? ""}:${photoId ?? ""}`}
          work={work}
          works={works}
          visitId={visitId}
          photoId={photoId}
        />
      )}
    </SavedWorkQuery>
  );
}
function SavedArtwork({
  work,
  works,
  visitId,
  photoId,
}: {
  work: SavedWork;
  works: readonly SavedWork[];
  visitId?: string;
  photoId?: string;
}) {
  const router = useRouter();
  const { scrollRef, headingRef, measureHeading, onScroll } = useScrollTitle(work.title);
  // The wall needs every saved work to place a newly hung one clear of the others.
  const wall = useCollectionWall(works);
  const saveLayout = useWallSave(wall);
  useWallFocusRefresh(wall);
  const { encounters, loading: loadingEncounters, error: encounterError } = useArtworkEncounters(work);
  const currentEncounter = encounters.find(({ visit }) => visit.localId === visitId);
  const hung = wall.draft?.items.find((item) => item.saveLocalId === work.localId);
  const wallFull = !hung && (wall.draft?.items.length ?? 0) >= LIMITS.wallItems;
  const canHang = canHangArtwork(work, wall.signedIn);
  function toggleWall(value: boolean) {
    if (!wall.draft || wall.saving || (value && wallFull)) return;
    const items = value
      ? [
          ...wall.draft.items,
          {
            placementId: randomUUID(),
            saveLocalId: work.localId,
            photoLocalId: firstWallPhotoId(work.localId, work.owner),
            layout: nextWallLayout(wall.pieces, savedFrame(work)),
          },
        ]
      : wall.draft.items.filter((item) => item.saveLocalId !== work.localId);
    wall.repository.setLayoutDraft({ ...wall.draft, items: layerByOrder(items) });
    void saveLayout();
  }
  return (
    <SafeAreaScrollView
      ref={scrollRef}
      style={{ flex: 1, backgroundColor: Gallery.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardDismissMode="interactive"
      contentContainerStyle={{ ...PanelLayout, paddingTop: Spacing.two, paddingBottom: Spacing.five }}
      onContentSizeChange={measureHeading}
      onScroll={onScroll}
    >
      <ArtworkAlbum
        key={currentEncounter?.visit.localId ?? "all"}
        work={work}
        frame={wall.frameOf(work)}
        visitId={currentEncounter?.visit.localId}
        photoId={photoId}
        headingRef={headingRef}
        onHeadingLayout={measureHeading}
      >
        {work.artworkId && (
          <ListenActions
            artworkId={work.artworkId}
            title={work.title}
            artist={work.artist}
            date={work.date}
            savedId={work.localId}
            imageUri={work.cropPath ? captureFileUri(work.cropPath) : undefined}
          />
        )}
      </ArtworkAlbum>
      {!canHang && (
        <View style={styles.panel}>
          <Text style={{ fontSize: 14, lineHeight: 21 }}>
            Saved on this iPhone. Waiting to sync before this artwork can appear on your public wall.
          </Text>
          <Text variant="metadata">On your wall · Waiting for sync</Text>
          <GalleryButton label="Back" onPress={() => router.back()} />
        </View>
      )}
      {work.artworkId ? (
        // Linking the saved work to another artwork is a new visit to that work's research.
        <ArtworkEnrichment key={work.artworkId} artworkId={work.artworkId} />
      ) : (
        work.scanId && <ScanEnrichment scanId={work.scanId} work={work} />
      )}
      <View style={styles.panel}>
        <ArtworkEncounterList
          work={work}
          encounters={encounters}
          loading={loadingEncounters}
          loadError={encounterError}
          visitId={currentEncounter?.visit.localId}
        />
      </View>
      {!!wall.draft && (
        <View style={styles.panel}>
          <Host matchContents={{ vertical: true }} colorScheme="light" seedColor={Gallery.accent}>
            <Switch
              label="On your wall"
              value={!!hung}
              onValueChange={toggleWall}
              disabled={wall.saving || !canHang || wallFull}
            />
          </Host>
          {wallFull && (
            <Text style={styles.caption}>
              Your wall holds {LIMITS.wallItems} artworks. Take one off to hang this piece.
            </Text>
          )}
          {hung && (
            <MotionPressable
              accessibilityRole="button"
              accessibilityLabel="Wall display options"
              onPress={() =>
                router.push({
                  pathname: "/wall-display",
                  params: { savedId: work.localId },
                })
              }
              style={styles.row}
            >
              <Image
                source="sf:slider.horizontal.3"
                tintColor={Gallery.ink}
                style={{ width: 22, height: 22 }}
                accessible={false}
              />
              <Text style={styles.rowLabel}>Wall display options</Text>
              <Image
                source="sf:chevron.right"
                tintColor={Gallery.muted}
                style={{ width: 13, height: 13 }}
                accessible={false}
              />
            </MotionPressable>
          )}
        </View>
      )}
      <WallSaveStatus wall={wall} onSave={saveLayout} style={styles.panel} />
    </SafeAreaScrollView>
  );
}

const styles = StyleSheet.create({
  panel: { ...GroupedPanel, gap: Spacing.two },
  caption: { fontSize: 13, lineHeight: 18, color: Gallery.muted },
  row: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: Gallery.separator,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingVertical: 6,
  },
  rowLabel: { flex: 1, fontSize: 17, lineHeight: 23, color: Gallery.ink },
});
