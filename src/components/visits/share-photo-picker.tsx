import { useEffect, useMemo } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { LoadingImage } from "@/components/loading-image";
import { PhotoStripSkeleton } from "@/components/loading-skeleton";
import { MotionPressable } from "@/components/motion-pressable";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, PanelLayout, Spacing } from "@/constants/theme";
import { selectVisitArtworkPhotos } from "@/db/repos/artwork-album";
import type { SavedWork } from "@/db/schema";
import { useLiveQuery } from "@/db/use-live-query";
import { photoUnrecoverable } from "@/lib/files/photo-transfer-needed";
import { captureFileUri } from "@/lib/files/photos";
import { reportError } from "@/lib/observability";
import { gridColumns } from "@/lib/ui/grid-columns";
import { playToggleHaptic } from "@/lib/ui/haptics";
import { useSafeAreaWidth } from "@/lib/ui/safe-area";

import { ShareTileImage } from "./share-artwork-tile";
import { VisitPage, VisitSymbol, visitStyles } from "./visit-ui";

const KIND_LABELS = { full: "full artwork", detail: "detail", label: "museum label" } as const;

function SelectAllButton({
  allSelected,
  disabled,
  onChange,
}: {
  allSelected: boolean;
  disabled?: boolean;
  onChange: (all: boolean) => void;
}) {
  return (
    <GalleryButton
      label={allSelected ? "Deselect all" : "Select all"}
      fullWidth={false}
      disabled={disabled}
      onPress={() => onChange(!allSelected)}
    />
  );
}

export function SharePhotoPicker({
  work,
  visitId,
  selected: selectedIds,
  disabled,
  onChange,
}: {
  work: SavedWork;
  visitId: string;
  selected: string[];
  disabled: boolean;
  onChange: (ids: string[]) => void;
}) {
  const { fontScale } = useWindowDimensions();
  const width = useSafeAreaWidth();
  const { data, updatedAt, error } = useLiveQuery(selectVisitArtworkPhotos(work.localId, visitId, work.owner), [
    work.localId,
    visitId,
    work.owner,
  ]);
  useEffect(() => {
    if (error) reportError(error, "visit.share-photos.load");
  }, [error]);
  const photos = useMemo(
    () => data.filter((row) => row.owner === work.owner && !photoUnrecoverable(row, work.cropStorageId)),
    [data, work.owner, work.cropStorageId],
  );
  const selected = selectedIds.filter((id) => photos.some((photo) => photo.localId === id));
  const columns = gridColumns(fontScale > 1.15 || width < 350 ? 2 : 3, width, fontScale);
  const gap = Spacing.two;
  const size = (width - 2 * PanelLayout.paddingHorizontal - (columns - 1) * gap) / columns;
  return (
    <VisitPage>
      <View style={styles.selection}>
        <Text style={visitStyles.caption}>
          {`${selected.length} of ${photos.length} ${photos.length === 1 ? "photo" : "photos"} selected`}
        </Text>
        {photos.length > 0 && (
          <SelectAllButton
            disabled={disabled}
            allSelected={photos.every((photo) => selected.includes(photo.localId))}
            onChange={(all) => onChange(all ? photos.map((photo) => photo.localId) : [])}
          />
        )}
      </View>
      {error ? (
        <Text accessibilityRole="alert" style={{ color: Gallery.destructive }}>
          Photos could not load. Go back and open this artwork again.
        </Text>
      ) : !updatedAt && data.length === 0 ? (
        <PhotoStripSkeleton />
      ) : null}
      <View style={[styles.grid, { gap }]}>
        {photos.map((photo) => {
          const on = selected.includes(photo.localId);
          return (
            <MotionPressable
              key={photo.localId}
              accessibilityRole="checkbox"
              accessibilityLabel={`Share ${KIND_LABELS[photo.kind]} photo`}
              accessibilityHint={photo.path ? undefined : "Photo unavailable on this iPhone."}
              accessibilityState={{ checked: on, disabled }}
              disabled={disabled}
              onPress={() => {
                playToggleHaptic(!on);
                onChange(on ? selected.filter((id) => id !== photo.localId) : [...selected, photo.localId]);
              }}
            >
              <ShareTileImage
                size={size}
                selected={on}
                badge={<VisitSymbol name="checkmark" size={15} color={Gallery.surface} />}
              >
                {photo.path ? (
                  <LoadingImage
                    uri={captureFileUri(photo.path)}
                    label={`${KIND_LABELS[photo.kind]} photo`}
                    thumbnail
                    style={{ width: size, height: size }}
                    contentFit="contain"
                  />
                ) : (
                  <View style={[styles.unavailable, { width: size, height: size }]}>
                    <VisitSymbol name="photo" size={24} />
                    <Text variant="metadata" themeColor="textSecondary">
                      Unavailable
                    </Text>
                  </View>
                )}
              </ShareTileImage>
            </MotionPressable>
          );
        })}
      </View>
    </VisitPage>
  );
}

const styles = StyleSheet.create({
  selection: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: Spacing.two,
  },
  grid: { flexDirection: "row", flexWrap: "wrap" },
  unavailable: {
    alignItems: "center",
    justifyContent: "center",
    gap: Spacing.one,
    paddingTop: Spacing.three,
    backgroundColor: Gallery.surface,
  },
});
