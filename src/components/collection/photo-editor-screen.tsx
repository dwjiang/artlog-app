import { Stack, useLocalSearchParams, useNavigation } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, Keyboard, View } from "react-native";

import { EmptyState } from "@/components/empty-state";
import { ListRow } from "@/components/list-row";
import { LoadingImage } from "@/components/loading-image";
import { ListSkeleton } from "@/components/loading-skeleton";
import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { CommitToolbar } from "@/components/sheet-controls";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, GroupedPanel, PanelLayout, Spacing } from "@/constants/theme";
import { editArtworkPhoto, selectArtworkPhotos } from "@/db/repos/artwork-album";
import { listSavedWorks } from "@/db/repos/saved-works";
import type { ArtworkPhoto } from "@/db/schema";
import { useLiveQuery } from "@/db/use-live-query";
import { useDiscardEditsGuard } from "@/hooks/use-discard-edits-guard";
import { useKeyboardReveal } from "@/hooks/use-keyboard-reveal";
import { useLocalOwner } from "@/lib/account/owner-store";
import { captureFileUri } from "@/lib/files/photos";
import { reportError } from "@/lib/observability";
import { showErrorToast } from "@/lib/ui/toast";

import { ArtworkQueryState } from "./artwork-query-state";
import { GalleryButton } from "./gallery-button";
import { adjustCropMenuItem } from "./photo-actions";
import { PhotoCaption, PhotoTypePicker } from "./photo-fields";
import { PhotoVisibility } from "./photo-visibility";
import { SavedWorkImage } from "./saved-work-image";
import { WallSheet } from "./wall-sheet";

export function PhotoEditorScreen() {
  const { savedId, photoId } = useLocalSearchParams<{
    savedId: string;
    photoId: string;
  }>();
  const owner = useLocalOwner();
  const [attempt, setAttempt] = useState(0);
  return (
    <PhotoQuery
      key={`${owner}:${savedId}:${photoId}:${attempt}`}
      owner={owner}
      savedId={savedId}
      photoId={photoId}
      onRetry={() => setAttempt((value) => value + 1)}
    />
  );
}
function PhotoQuery({
  owner,
  savedId,
  photoId,
  onRetry,
}: {
  owner: string;
  savedId: string;
  photoId: string;
  onRetry: () => void;
}) {
  const photos = useLiveQuery(selectArtworkPhotos(savedId, owner), [savedId, owner]);
  useEffect(() => {
    if (photos.error) reportError(photos.error, "collection.photo.load");
  }, [photos.error]);
  const photo = photos.data.find(
    (row) => row.owner === owner && row.savedLocalId === savedId && row.localId === photoId && row.deletedAt === null,
  );
  return photo ? (
    <PhotoEditor key={`${owner}:${photoId}`} photo={photo} />
  ) : (
    <ArtworkQueryState item="Photo" loading={!photos.updatedAt} error={photos.error} onRetry={onRetry} />
  );
}
function PhotoEditor({ photo }: { photo: ArtworkPhoto }) {
  const [initial] = useState({ caption: photo.caption ?? "", kind: photo.kind });
  const [caption, setCaption] = useState(initial.caption);
  const [kind, setKind] = useState(initial.kind);
  const [moving, setMoving] = useState(false);
  const [captionFocused, setCaptionFocused] = useState(false);
  const leave = useDiscardEditsGuard({ edited: caption !== initial.caption || kind !== initial.kind });
  const { scrollRef, regionRef, onScroll, onFieldChange, onFieldContentSizeChange } = useKeyboardReveal(captionFocused);
  const [imageFailed, setImageFailed] = useState(false);
  const works = useLiveQuery(listSavedWorks(photo.owner), [photo.owner]);
  useEffect(() => {
    if (works.error) {
      reportError(works.error, "collection.photo-destinations.load");
    }
  }, [works.error]);
  const destinations = works.data.filter(
    (work) => work.owner === photo.owner && work.localId !== photo.savedLocalId && work.deletedAt === null,
  );
  const navigation = useNavigation();
  const execute = (
    action: "save" | "move" | "delete",
    patch: Parameters<typeof editArtworkPhoto>[1],
    retry = false,
  ) => {
    try {
      editArtworkPhoto(photo.localId, patch, photo.owner);
      // The error toast outlives the screen, so its Retry can arrive after the person has gone elsewhere.
      if (navigation.isFocused()) leave();
    } catch (cause) {
      reportError(cause, "collection.photo.update", { data: { action, retry } });
      showErrorToast("Couldn’t update this photo.", () => execute(action, patch, true));
    }
  };
  return (
    <>
      {/* A long caption scrolls its label off, so Done sits in the bar, beside Save, while the caption is edited. */}
      <CommitToolbar
        label="Save"
        onPress={() => execute("save", { kind, caption })}
        onDone={captionFocused ? () => Keyboard.dismiss() : undefined}
      >
        <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel="More options" tintColor={Gallery.ink}>
          {adjustCropMenuItem(photo, imageFailed)}
          <Stack.Toolbar.MenuAction
            icon="arrow.right"
            onPress={() => {
              Keyboard.dismiss();
              setMoving(true);
            }}
          >
            Move to Another Artwork
          </Stack.Toolbar.MenuAction>
          <Stack.Toolbar.Menu inline>
            <Stack.Toolbar.MenuAction
              icon="trash"
              destructive
              onPress={() =>
                Alert.alert(
                  "Delete this photo?",
                  "This removes the photo from your album, wall placements, and shared visits. Your artwork and visits stay.",
                  [
                    { text: "Cancel", style: "cancel" },
                    {
                      text: "Delete Photo",
                      style: "destructive",
                      onPress: () => execute("delete", { deletedAt: Date.now() }),
                    },
                  ],
                )
              }
            >
              Delete Photo…
            </Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        </Stack.Toolbar.Menu>
      </CommitToolbar>
      <SafeAreaScrollView
        ref={scrollRef}
        style={{ flex: 1, backgroundColor: Gallery.groupedBackground }}
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        onScroll={onScroll}
        contentContainerStyle={{ ...PanelLayout, paddingTop: Spacing.two, paddingBottom: Spacing.five }}
      >
        {photo.path && !imageFailed ? (
          <LoadingImage
            uri={captureFileUri(photo.path)}
            onError={() => setImageFailed(true)}
            style={{ width: "100%", height: 266 }}
            contentFit="contain"
            label="Your artwork photo"
          />
        ) : (
          <View
            style={{
              minHeight: 200,
              justifyContent: "center",
              padding: 20,
              backgroundColor: Gallery.fill,
            }}
          >
            <Text style={{ color: Gallery.muted }}>
              {imageFailed
                ? "Image unavailable. Your photo details are still here."
                : "Photo unavailable on this iPhone. You can still edit its details."}
            </Text>
          </View>
        )}
        <PhotoTypePicker value={kind} onChange={setKind} />
        <View style={{ ...GroupedPanel, gap: Spacing.two }}>
          <View ref={regionRef} style={{ gap: Spacing.two }}>
            <PhotoCaption
              onFocus={() => setCaptionFocused(true)}
              onBlur={() => setCaptionFocused(false)}
              value={caption}
              onChange={onFieldChange}
              onChangeText={setCaption}
              onContentSizeChange={onFieldContentSizeChange}
            />
          </View>
          <PhotoVisibility savedId={photo.savedLocalId} photoId={photo.localId} />
        </View>
        {moving && (
          <WallSheet title="Move Photo" grouped onDismiss={() => setMoving(false)}>
            <View style={{ ...PanelLayout, paddingTop: Spacing.two, paddingBottom: Spacing.content }}>
              {works.error ? (
                <View style={GroupedPanel}>
                  <Text accessibilityRole="alert" style={{ color: Gallery.destructive }}>
                    Couldn’t load your artworks. Close and reopen this photo to try again.
                  </Text>
                </View>
              ) : !works.updatedAt && destinations.length === 0 ? (
                <ListSkeleton label="Loading artworks…" rows={3} card />
              ) : destinations.length === 0 ? (
                <EmptyState
                  compact
                  title="No other artworks available."
                  detail="Save another artwork before moving this photo. Your photo and edits can stay here."
                >
                  <GalleryButton label="Keep it here" fullWidth onPress={() => setMoving(false)} />
                </EmptyState>
              ) : null}
              {destinations.length > 0 && (
                <>
                  <View>
                    {destinations.map((work, index) => (
                      <ListRow
                        key={work.localId}
                        title={work.title}
                        subtitle={work.artist}
                        accessibilityLabel={`Move photo to ${work.title}`}
                        first={index === 0}
                        last={index === destinations.length - 1}
                        accessory="chevron"
                        leading={
                          <SavedWorkImage
                            path={work.cropPath}
                            title={work.title}
                            contain
                            style={{ width: 48, height: 48 }}
                          />
                        }
                        onPress={() => execute("move", { savedLocalId: work.localId, kind, caption })}
                      />
                    ))}
                  </View>
                  <Text variant="metadata" themeColor="textSecondary">
                    The photo’s type and caption move with it.
                  </Text>
                </>
              )}
            </View>
          </WallSheet>
        )}
      </SafeAreaScrollView>
    </>
  );
}
