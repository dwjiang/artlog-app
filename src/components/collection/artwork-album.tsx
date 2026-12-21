import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { Image } from "expo-image";
import { router } from "expo-router";
import { useEffect, useState, type ComponentRef, type ReactNode, type Ref } from "react";
import { StyleSheet, View } from "react-native";

import { ActionStack } from "@/components/action-stack";
import { PhotoButton } from "@/components/artwork/artwork-frame";
import { ArtworkIdentity } from "@/components/artwork/artwork-identity";
import { PhotoGallery } from "@/components/artwork/photo-gallery";
import { EmptyState, EmptySymbol } from "@/components/empty-state";
import { LoadingImage } from "@/components/loading-image";
import { ImageSkeleton } from "@/components/loading-skeleton";
import { PhotoViewer, PhotoViewerButton } from "@/components/photo-viewer";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, GroupedPanel, PanelLayout, Radius } from "@/constants/theme";
import { selectArtworkPhotos } from "@/db/repos/artwork-album";
import type { SavedWork } from "@/db/schema";
import { captureFileUri } from "@/lib/files/photos";
import { reportError } from "@/lib/observability";
import { knownImageSize, rememberImageSize } from "@/lib/ui/image-sizes";
import { useFramedPhotos } from "@/lib/wall/framed-crop";
import type { WallFrame } from "@/shared/wall/frames";

import { GalleryButton } from "./gallery-button";
import { NativeSegmentedPicker } from "./native-segmented-picker";

export function ArtworkAlbum({
  work,
  frame,
  visitId,
  photoId,
  headingRef,
  onHeadingLayout,
  children,
}: {
  work: SavedWork;
  /** Hangs the cropped painting; other photos stay as they were taken. */
  frame: WallFrame;
  visitId?: string;
  photoId?: string;
  headingRef?: Ref<ComponentRef<typeof Text>>;
  onHeadingLayout?: () => void;
  children?: ReactNode;
}) {
  const photos = useLiveQuery(selectArtworkPhotos(work.localId, work.owner), [work.localId, work.owner]);
  useEffect(() => {
    if (photos.error) reportError(photos.error, "collection.album.load");
  }, [photos.error]);
  const [scope, setScope] = useState<"all" | "visit">(visitId ? "visit" : "all");
  const [requestedPhoto, setRequestedPhoto] = useState(photoId);
  const [page, setPage] = useState(0);
  const { cropOf, failedPhotos, markFailed } = useFramedPhotos();
  const [photoSizes, setPhotoSizes] = useState<Record<string, { width: number; height: number }>>({});
  // The viewer keeps its photo while it fades out after closing.
  const [viewer, setViewer] = useState<{ photoId: string; open: boolean }>();
  const rows = photos.data.filter(
    (row) =>
      row.owner === work.owner
      && row.savedLocalId === work.localId
      && (scope === "all" || row.visitLocalId === visitId),
  );
  const lastPage = Math.max(0, rows.length - 1);
  if (requestedPhoto && (photos.updatedAt || rows.length > 0)) {
    setPage(
      Math.max(
        0,
        rows.findIndex((row) => row.localId === requestedPhoto),
      ),
    );
    setRequestedPhoto(undefined);
  } else if (page > lastPage) {
    setPage(lastPage);
  }
  const loading = rows.length === 0 && !photos.updatedAt && !photos.error;
  const viewed = rows.find((row) => row.localId === viewer?.photoId);
  const museum = work.institution || work.venueName;
  const openDetails = (photoId: string) =>
    router.push({ pathname: "/photo-details", params: { savedId: work.localId, photoId } });
  // The gallery takes a photo's shape from its size, so a size known before the photo loads keeps the title in place.
  const sizeOf = (path: string | null, selected: boolean) =>
    path ? (photoSizes[path] ?? (selected ? knownImageSize(captureFileUri(path)) : undefined)) : undefined;
  function addPhotos() {
    router.push({
      pathname: "/add-photos",
      params: {
        draftId: `saved:${work.localId}`,
        savedId: work.localId,
        title: work.title,
        visitId: scope === "visit" ? visitId : undefined,
      },
    });
  }
  return (
    <View style={{ gap: PanelLayout.gap }}>
      {!!visitId && (
        <NativeSegmentedPicker
          grouped
          label="Photo scope"
          value={scope}
          onChange={(value) => {
            setScope(value);
            setPage(0);
          }}
          options={[
            { value: "visit", label: "This visit" },
            { value: "all", label: "All photos" },
          ]}
        />
      )}
      {loading ? (
        // The album opens on the saved capture, so the loading gallery takes its place and shape.
        <PhotoGallery
          photos={[
            {
              id: "loading",
              label: "photo 1",
              frame: work.cropPath ? frame : undefined,
              ...sizeOf(work.cropPath ?? work.photoPath, true),
            },
          ]}
          page={0}
          onPageChange={() => {}}
          onAddPhotos={addPhotos}
          renderPhoto={(_photo, _index, size) => <ImageSkeleton label="Loading photos…" style={size} />}
          renderThumbnail={() => <View style={styles.thumbnailPlaceholder} />}
        />
      ) : (
        rows.length === 0
        && (photos.error ? (
          <Text accessibilityRole="alert" style={styles.secondary}>
            Photos couldn’t load. Close and reopen this artwork to try again.
          </Text>
        ) : (
          <View
            style={{
              minHeight: 160,
              ...GroupedPanel,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <EmptySymbol name="photo" />
          </View>
        ))
      )}
      {rows.length > 0 && (
        <PhotoGallery
          photos={rows.map((photo, index) => {
            const crop = cropOf(work, photo);
            return {
              ...photo,
              ...sizeOf(crop ?? photo.path, !!crop || index === page),
              id: photo.localId,
              label: `${photo.kind} photo ${index + 1}`,
              shown: crop ?? photo.path,
              frame: crop ? frame : undefined,
            };
          })}
          page={page}
          onPageChange={setPage}
          onAddPhotos={addPhotos}
          renderPhoto={({ shown, kind, path }, index, size) =>
            shown && !failedPhotos[shown] ? (
              <LoadingImage
                uri={captureFileUri(shown)}
                label={`${kind} photo ${index + 1} of ${work.title}`}
                onLoad={({ source: { width, height } }) => {
                  rememberImageSize(captureFileUri(shown), { width, height });
                  setPhotoSizes((previous) =>
                    previous[shown]?.width === width && previous[shown]?.height === height
                      ? previous
                      : { ...previous, [shown]: { width, height } },
                  );
                }}
                onError={() => markFailed(shown)}
                style={size}
                contentFit="contain"
              />
            ) : (
              <View style={[size, styles.unavailable]}>
                <Text style={styles.secondary}>
                  {path ? `Image unavailable · ${work.title}` : `Photo unavailable on this iPhone · ${work.title}`}
                </Text>
              </View>
            )
          }
          wrapPhoto={(photo, index, picture) => {
            // A photo that can't be shown still opens its details, where it can be moved or deleted.
            const viewable = !!photo.path && !failedPhotos[photo.path];
            return (
              <View style={styles.photoControls}>
                <PhotoButton
                  accessibilityLabel={`${viewable ? "View" : "Edit"} ${photo.kind} photo ${index + 1}`}
                  accessibilityActions={viewable ? [{ name: "details", label: "Photo details" }] : undefined}
                  onAccessibilityAction={() => openDetails(photo.localId)}
                  onPress={() =>
                    viewable ? setViewer({ photoId: photo.localId, open: true }) : openDetails(photo.localId)
                  }
                >
                  {picture}
                </PhotoButton>
                {index === page && photo.kind !== "label" && viewable && (
                  <View style={styles.cropAction}>
                    <GalleryButton
                      label={`Adjust crop for ${photo.kind} photo ${index + 1}`}
                      icon="crop"
                      iconOnly
                      tone="ink"
                      fullWidth={false}
                      cornerRadius={Radius.full}
                      onPress={() =>
                        router.push({
                          pathname: "/adjust-crop",
                          params: { savedId: work.localId, photoId: photo.localId },
                        })
                      }
                    />
                  </View>
                )}
              </View>
            );
          }}
          renderThumbnail={({ path, kind }, index) =>
            path && !failedPhotos[path] ? (
              <LoadingImage
                uri={captureFileUri(path)}
                label={`${kind} thumbnail ${index + 1}`}
                onError={() => markFailed(path)}
                contentFit="cover"
                style={{ width: "100%", height: "100%" }}
              />
            ) : (
              <View style={[{ flex: 1 }, styles.unavailable]}>
                <Image source="sf:photo" tintColor={Gallery.muted} style={{ width: 22, height: 22 }} />
              </View>
            )
          }
        />
      )}
      {viewed?.path && (
        <PhotoViewer
          visible={!!viewer?.open}
          uri={captureFileUri(viewed.path)}
          label={`${viewed.kind} photo of ${work.title}`}
          onClose={() => setViewer((current) => current && { ...current, open: false })}
          actions={
            <PhotoViewerButton
              icon="info.circle"
              label="Photo details"
              onPress={() => {
                setViewer((current) => current && { ...current, open: false });
                openDetails(viewed.localId);
              }}
            />
          }
        />
      )}
      <ArtworkIdentity
        title={work.title}
        artist={work.artist || "Artist unknown"}
        date={work.date}
        medium={work.medium ?? undefined}
        institution={museum ?? undefined}
        selectable
        headingRef={headingRef}
        onHeadingLayout={onHeadingLayout}
      >
        {children}
      </ArtworkIdentity>
      {rows.length === 0 && !!photos.updatedAt && !photos.error && (
        <View style={GroupedPanel}>
          <EmptyState
            inset={false}
            title={scope === "visit" ? "No photos from this visit yet." : "No photos yet."}
            detail={
              scope === "visit"
                ? "Add a photo from this visit, or look through the rest of this artwork’s photos."
                : "Add photos of the artwork, its details, or its wall label."
            }
          >
            <ActionStack
              textActions={
                scope === "visit" && (
                  <GalleryButton
                    label="View all photos"
                    fullWidth
                    onPress={() => {
                      setScope("all");
                      setPage(0);
                    }}
                  />
                )
              }
            >
              <GalleryButton label="Add photos" variant="filled" fullWidth onPress={addPhotos} />
            </ActionStack>
          </EmptyState>
        </View>
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  // Leave the center tappable even when the crop button is wider than the picture.
  photoControls: { minWidth: 44 + 2 * (44 + 10), minHeight: 60, justifyContent: "center", alignItems: "center" },
  cropAction: {
    position: "absolute",
    bottom: 8,
    right: 8,
    borderRadius: Radius.full,
    backgroundColor: Gallery.paper,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Gallery.separator,
  },
  unavailable: { backgroundColor: Gallery.fill, alignItems: "center", justifyContent: "center", padding: 8 },
  thumbnailPlaceholder: { flex: 1, backgroundColor: Gallery.fill },
  secondary: { color: Gallery.muted, fontSize: 13, lineHeight: 18 },
});
