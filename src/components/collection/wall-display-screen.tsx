import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import { EmptyActions, EmptyState } from "@/components/empty-state";
import { EmptyFrames } from "@/components/empty-state-art";
import { LoadingRing } from "@/components/loading-ring";
import { FormSkeleton } from "@/components/loading-skeleton";
import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, Spacing } from "@/constants/theme";
import { listSavedWorks } from "@/db/repos/saved-works";
import type { SavedWork } from "@/db/schema";
import { useLiveQuery } from "@/db/use-live-query";
import { useScrollTitle } from "@/hooks/use-scroll-title";
import { useLocalOwner } from "@/lib/account/owner-store";
import { failureDetails } from "@/lib/failure-step";
import { reportError } from "@/lib/observability";
import { useSafeAreaWidth } from "@/lib/ui/safe-area";
import { useCollectionWall } from "@/lib/wall/use-collection-wall";
import { isWallConflict, wallSaveError } from "@/lib/wall/wall-save-error";
import { arrangeWall, wallAspect, type WallPiece } from "@/shared/wall/arrangement";
import { WALL_FRAMES as wallFrames } from "@/shared/wall/frames";

import { ArtworkQueryState } from "./artwork-query-state";
import { GalleryButton } from "./gallery-button";
import { PhotoVisibility } from "./photo-visibility";
import { WallArtwork } from "./wall-artwork";
import { WallFramePicker } from "./wall-options";
import { WallPhotoPicker } from "./wall-photo-picker";
import { wallpaperStyle } from "./wallpaper";

export function WallDisplayScreen({ savedId }: { savedId: string }) {
  const owner = useLocalOwner();
  const [attempt, setAttempt] = useState(0);
  return (
    <WallDisplayQuery
      key={`${owner}:${savedId}:${attempt}`}
      owner={owner}
      savedId={savedId}
      onRetry={() => setAttempt((value) => value + 1)}
    />
  );
}

function WallDisplayQuery({ owner, savedId, onRetry }: { owner: string; savedId: string; onRetry: () => void }) {
  const { data, error, updatedAt } = useLiveQuery(listSavedWorks(owner), [owner]);
  useEffect(() => {
    if (error) reportError(error, "collection.artwork.load");
  }, [error]);
  const work = data.find((row) => row.owner === owner && row.localId === savedId);
  return work ? (
    <WallDisplay work={work} works={data} />
  ) : (
    <ArtworkQueryState item="Artwork" loading={!updatedAt} error={error} onRetry={onRetry} />
  );
}

/** Everything about how one hung artwork appears on the wall: its frame and the photo shown. */
function WallDisplay({ work, works }: { work: SavedWork; works: readonly SavedWork[] }) {
  const router = useRouter();
  const width = useSafeAreaWidth();
  const { onHeadingLayout, onScroll } = useScrollTitle(work.title);
  // The artworks hung around this one may have to move when its size changes.
  const wall = useCollectionWall(works);
  const [measuring, setMeasuring] = useState(false);
  const busy = wall.pending || measuring;
  const hung = wall.draft?.items.find((item) => item.saveLocalId === work.localId);
  const opening = !hung && wall.loading;
  const piece = wall.pieces.find((item) => item.localId === hung?.placementId);
  async function saveLayout() {
    wall.setError(undefined);
    try {
      await wall.repository.publishLayout();
    } catch (cause) {
      reportError(cause, "wall.layout.publish", { data: failureDetails(cause) });
      wall.setError(wallSaveError(cause, "Your wall change was not saved. Tap Retry to save these changes."));
    }
  }
  const discardLayout = () => {
    wall.repository.discardDrafts();
    wall.setError(undefined);
  };
  function change(next: WallPiece) {
    // While a photo was measured, this screen may have closed or another save begun.
    const { acknowledged, pending } = wall.repository.getSnapshot();
    if (!wall.draft || !acknowledged || pending) return;
    const layouts = arrangeWall(
      wall.pieces.map((item) => (item.localId === next.localId ? next : item)),
      { [next.localId]: next.layout },
      width,
    );
    wall.repository.setLayoutDraft({
      ...wall.draft,
      items: wall.draft.items.map((item) => ({
        ...item,
        photoLocalId: item.placementId === next.localId ? next.photoLocalId : item.photoLocalId,
        layout: layouts[item.placementId] ?? item.layout,
      })),
    });
    void saveLayout();
  }
  async function changePhoto(photoLocalId: string) {
    if (!piece || busy) return;
    setMeasuring(true);
    const cropAspectRatio = await wall.measurePhoto(work.localId, photoLocalId);
    setMeasuring(false);
    change({ ...piece, photoLocalId, cropAspectRatio });
  }
  return (
    <SafeAreaScrollView
      style={{ flex: 1, backgroundColor: Gallery.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.content}
      scrollEnabled={!opening}
      bounces={!!hung}
      onScroll={onScroll}
    >
      {opening ? (
        <FormSkeleton label="Opening your wall…" />
      ) : !wall.draft ? (
        <Text style={styles.caption}>Your wall is unavailable right now.</Text>
      ) : !hung ? (
        <>
          <Text variant="pageTitle" accessibilityRole="header" onLayout={onHeadingLayout}>
            {work.title}
          </Text>
          <EmptyState
            inset={false}
            compactTitle
            visual={<EmptyFrames />}
            title="Not on your wall."
            detail="Add this artwork to your wall to choose a frame and photo."
          >
            <EmptyActions
              action={{
                label: "View wall",
                onPress: () => router.dismissTo({ pathname: "/collection", params: { view: "wall" } }),
              }}
            />
          </EmptyState>
        </>
      ) : (
        <>
          {piece && (
            <View
              accessible
              accessibilityRole="image"
              accessibilityLabel={`${work.title}, ${wallFrames.find((frame) => frame.value === hung.layout.frame)?.name} frame preview`}
              style={[styles.preview, wallpaperStyle(wall.draft)]}
            >
              <WallArtwork piece={piece} width={Math.min(width - 88, 188 * wallAspect(piece))} />
            </View>
          )}
          <Text
            variant="pageTitle"
            accessibilityRole="header"
            numberOfLines={2}
            adjustsFontSizeToFit
            minimumFontScale={0.6}
            style={{ color: Gallery.ink }}
            onLayout={onHeadingLayout}
          >
            {work.title}
          </Text>
          <View style={styles.section}>
            <Text style={styles.label}>Frame</Text>
            <WallFramePicker
              piece={piece}
              value={hung.layout.frame}
              disabled={busy}
              onChange={(frame) => piece && change({ ...piece, layout: { ...piece.layout, frame } })}
            />
          </View>
          <View style={styles.section}>
            <Text style={styles.label}>Wall photo</Text>
            <View pointerEvents={busy ? "none" : "auto"}>
              <WallPhotoPicker
                compact
                savedId={work.localId}
                selectedId={hung.photoLocalId}
                onSelect={(photoLocalId) => void changePhoto(photoLocalId)}
              />
            </View>
            <Text style={styles.caption}>Only the selected photo appears on your wall.</Text>
            {hung.photoLocalId && <PhotoVisibility savedId={work.localId} photoId={hung.photoLocalId} />}
          </View>
        </>
      )}
      {wall.error && (
        <View style={{ gap: 8 }}>
          <Text accessibilityRole="alert" style={{ color: Gallery.destructive }}>
            {wall.error}
          </Text>
          <View style={styles.actions}>
            <GalleryButton
              label="Retry"
              disabled={wall.pending}
              onPress={() => {
                if (wall.layoutDraft) void saveLayout();
                else void wall.refresh();
              }}
            />
            {wall.layoutDraft && isWallConflict(wall.error) && (
              <GalleryButton label="Discard unsaved change" disabled={wall.pending} onPress={discardLayout} />
            )}
          </View>
        </View>
      )}
      {wall.pending && <LoadingRing accessibilityLabel="Saving wall changes…" />}
      {hung && !wall.pending && !wall.error && <Text style={styles.caption}>Changes save automatically.</Text>}
    </SafeAreaScrollView>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20, paddingVertical: 4, gap: 12 },
  section: { gap: 8 },
  preview: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    paddingVertical: 4,
  },
  label: { fontSize: 16, fontWeight: "600", color: Gallery.ink },
  caption: { fontSize: 13, lineHeight: 18, color: Gallery.muted },
  actions: { flexDirection: "row", flexWrap: "wrap", columnGap: Spacing.three },
});
