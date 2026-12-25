import { useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { EmptyActions, EmptyState } from "@/components/empty-state";
import { EmptyFrames } from "@/components/empty-state-art";
import { FormSkeleton } from "@/components/loading-skeleton";
import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery } from "@/constants/theme";
import type { SavedWork } from "@/db/schema";
import { useScrollTitle } from "@/hooks/use-scroll-title";
import { useSafeAreaWidth } from "@/lib/ui/safe-area";
import { useCollectionWall } from "@/lib/wall/use-collection-wall";
import { useWallSave } from "@/lib/wall/use-wall-save";
import { arrangeWall, wallAspect, type WallPiece } from "@/shared/wall/arrangement";
import { WALL_FRAMES as wallFrames } from "@/shared/wall/frames";

import { PhotoVisibility } from "./photo-visibility";
import { SavedWorkQuery } from "./saved-work-query";
import { WallArtwork } from "./wall-artwork";
import { WallFramePicker } from "./wall-options";
import { WallPhotoPicker } from "./wall-photo-picker";
import { WallSaveStatus } from "./wall-save-status";
import { wallpaperStyle } from "./wallpaper";

export function WallDisplayScreen({ savedId }: { savedId: string }) {
  return (
    <SavedWorkQuery savedId={savedId}>{(work, works) => <WallDisplay work={work} works={works} />}</SavedWorkQuery>
  );
}

function WallDisplay({ work, works }: { work: SavedWork; works: readonly SavedWork[] }) {
  const router = useRouter();
  const width = useSafeAreaWidth();
  const { onHeadingLayout, onScroll } = useScrollTitle(work.title);
  // The artworks hung around this one may have to move when its size changes.
  const wall = useCollectionWall(works);
  const saveLayout = useWallSave(wall);
  const [measuring, setMeasuring] = useState(false);
  const busy = wall.saving || measuring;
  const hung = wall.draft?.items.find((item) => item.saveLocalId === work.localId);
  const opening = !hung && wall.loading;
  const piece = wall.pieces.find((item) => item.localId === hung?.placementId);
  function change(next: WallPiece) {
    if (!wall.draft || wall.saving) return;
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
    const measuredFor = wall.repository.getSnapshot();
    setMeasuring(true);
    const cropAspectRatio = await wall.measurePhoto(work.localId, photoLocalId);
    setMeasuring(false);
    // Meanwhile this screen may have closed, or another screen's save begun or already replaced this wall.
    if (wall.repository.getSnapshot() !== measuredFor) return;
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
      ) : !hung || !piece ? (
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
          <View
            accessible
            accessibilityRole="image"
            accessibilityLabel={`${work.title}, ${wallFrames.find((frame) => frame.value === hung.layout.frame)?.name} frame preview`}
            style={[styles.preview, wallpaperStyle(wall.draft)]}
          >
            <WallArtwork piece={piece} width={Math.min(width - 88, 188 * wallAspect(piece))} />
          </View>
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
              onChange={(frame) => change({ ...piece, layout: { ...piece.layout, frame } })}
            />
          </View>
          <View style={styles.section}>
            <Text style={styles.label}>Wall photo</Text>
            <View pointerEvents={busy ? "none" : "auto"}>
              <WallPhotoPicker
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
      <WallSaveStatus wall={wall} onSave={saveLayout} style={styles.section} />
      {hung && !wall.saving && !wall.error && <Text style={styles.caption}>Changes save automatically.</Text>}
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
});
