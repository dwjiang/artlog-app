import * as Sentry from "@sentry/react-native";
import { randomUUID } from "expo-crypto";
import * as ImagePicker from "expo-image-picker";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import { useEffect, useRef, useState } from "react";
import { AppState, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { usePhotoOutput } from "react-native-vision-camera";

import { GalleryButton } from "@/components/collection/gallery-button";
import { PhotoCaption, PhotoTypePicker } from "@/components/collection/photo-fields";
import { SavedWorkImage } from "@/components/collection/saved-work-image";
import { LoadingImage } from "@/components/loading-image";
import { LoadingRing } from "@/components/loading-ring";
import { MotionPressable } from "@/components/motion-pressable";
import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { ThemedText } from "@/components/themed-text";
import { Gallery, GroupedPanel, PanelLayout, Spacing } from "@/constants/theme";
import { saveArtworkSession, selectArtworkPhotos } from "@/db/repos/artwork-album";
import { getPendingScan } from "@/db/repos/pending-scans";
import { getSavedWork, listSavedWorks } from "@/db/repos/saved-works";
import { getVisit } from "@/db/repos/visits";
import { useLiveQuery } from "@/db/use-live-query";
import { useReportError } from "@/hooks/use-report-error";
import { captureOwner, useLocalOwner } from "@/lib/account/owner-store";
import { checkAlbumPhoto } from "@/lib/capture/check-album-photo";
import { extractCaptureMeta } from "@/lib/capture/exif";
import {
  changePhotoDraft,
  clearPhotoDraft,
  hasUnreviewedPhotos,
  keepPhoto,
  onPhotoDraftChange,
  readPhotoDraft,
  readPhotoSession,
  settleInterruptedCheck,
  withPhotoKind,
  writePhotoDraft,
  type DraftPhoto,
} from "@/lib/capture/photo-draft";
import { captureVisitChoice } from "@/lib/capture/visit-choice";
import { keepPhotos, shrinkLibraryPhoto } from "@/lib/files/kept-photos";
import { captureFileUri, persistArtworkPhoto } from "@/lib/files/photos";
import { removeUnreferencedPhotos } from "@/lib/files/unreferenced-photos";
import { SHARING_NOTICE } from "@/lib/label/contribute";
import { reportError } from "@/lib/observability";
import { useDisclosedContribution } from "@/lib/result/use-disclosed-contribution";
import { useSaveResult } from "@/lib/result/use-save-result";
import { useSafeAreaWidth } from "@/lib/ui/safe-area";
import { showToast } from "@/lib/ui/toast";
import { withEndVisitPrompt } from "@/lib/venue/end-visit-prompt";
import { visitForSave } from "@/lib/venue/use-venue";
import { venueNameById } from "@/lib/venue/venue-db";
import type { PhotoKind } from "@/shared/collection/album";

import type { Id } from "../../../convex/_generated/dataModel";
import { CameraPermission } from "./camera-permission";
import { CaptureContextButton } from "./capture-context-button";
import { TapToFocusCamera } from "./tap-to-focus-camera";
import { useCameraSession } from "./use-camera-session";

const MAX_CHECKS_PER_BATCH = 5;

type PhotoOperation = "camera" | "library" | "saving" | "separating";

export function AddPhotosScreen() {
  const params = useLocalSearchParams<{
    draftId: string;
    title?: string;
    savedId?: string;
    visitId?: string;
    objectId?: string;
  }>();
  const owner = useLocalOwner();
  return <PhotoSession key={`${owner}:${params.draftId}`} {...params} owner={owner} />;
}
function PhotoSession({
  draftId,
  title,
  savedId,
  visitId,
  objectId,
  owner,
}: {
  draftId: string;
  title?: string;
  savedId?: string;
  visitId?: string;
  objectId?: string;
  owner: string;
}) {
  const router = useRouter();
  const { fontScale } = useWindowDimensions();
  const width = useSafeAreaWidth();
  const [target, setTarget] = useState<Awaited<ReturnType<typeof getSavedWork>>>();
  useEffect(() => {
    let current = true;
    if (savedId) {
      void (async () => {
        try {
          const work = await getSavedWork(savedId, owner);
          if (current) setTarget(work);
        } catch (error) {
          reportError(error, "capture.load_album");
        }
      })();
    }
    return () => {
      current = false;
    };
  }, [savedId, owner]);
  const input = readPhotoSession(owner, draftId).saveInput;
  const [photos, setPhotos] = useState(() => readPhotoDraft(owner, draftId));
  useEffect(() => onPhotoDraftChange(owner, draftId, setPhotos), [owner, draftId]);
  const album = useLiveQuery(selectArtworkPhotos(savedId ?? "", owner), [savedId, owner]);
  useReportError(album.error, "capture.load_album");
  // An artwork holds 100 photos, and a new one starts with its scan. A photo just saved is in the album and the draft.
  const unstored = photos.filter((photo) => !album.data.some((stored) => stored.localId === photo.localId));
  const room = 100 - (savedId ? album.data.length : 1) - unstored.length;
  const newArtwork = useSaveResult();
  const [kind, setKind] = useState<PhotoKind>("detail");
  const [selected, setSelected] = useState<string | undefined>(
    () => readPhotoDraft(owner, draftId).find((photo) => photo.review)?.localId ?? "",
  );
  const [removed, setRemoved] = useState<DraftPhoto>();
  const [operation, setOperation] = useState<PhotoOperation>();
  const camera = useCameraSession();
  const [error, setError] = useState<string>();
  const busy = operation !== undefined;
  const focused = useIsFocused();
  // The ref holds the lock between a press and the render that disables the buttons.
  const busyRef = useRef(false);
  const begin = (next: PhotoOperation) => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setOperation(next);
    setError(undefined);
    return true;
  };
  const finish = () => {
    busyRef.current = false;
    setOperation(undefined);
  };
  const [appState, setAppState] = useState(AppState.currentState);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", setAppState);
    return () => subscription.remove();
  }, []);
  // A removed photo stays on disk only while Undo is offered; leaving the screen discards its file.
  const removedRef = useRef<DraftPhoto>(undefined);
  useEffect(() => {
    removedRef.current = removed;
  }, [removed]);
  useEffect(
    () => () => {
      if (removedRef.current) void removeUnreferencedPhotos([removedRef.current.path]);
    },
    [],
  );
  const active = focused && appState === "active";
  const output = usePhotoOutput({ containerFormat: "jpeg", quality: 1 });
  const currentPhoto = photos.find((photo) => photo.localId === selected);
  const addingLabel = photos.some((photo) => photo.review === "checking") ? "Checking added photos…" : "Adding photos…";
  function update(change: (stored: DraftPhoto[]) => DraftPhoto[]) {
    changePhotoDraft(owner, draftId, change);
  }
  function updatePhoto(localId: string, change: (photo: DraftPhoto) => DraftPhoto) {
    update((stored) => stored.map((photo) => (photo.localId === localId ? change(photo) : photo)));
  }
  async function acquire(source: "camera" | "library") {
    if (!begin(source)) return;
    const session = captureOwner();
    try {
      const sources: { uri: string; capturedAt: number }[] = [];
      if (source === "camera") {
        const photo = await output.capturePhotoToFile({}, {});
        sources.push({
          uri: `file://${photo.filePath}`,
          capturedAt: Date.now(),
        });
      } else {
        const result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ["images"],
          allowsMultipleSelection: true,
          selectionLimit: Math.max(1, room),
          orderedSelection: true,
          exif: true,
          quality: 1,
        });
        if (!result.canceled) {
          sources.push(
            ...result.assets.map((photo) => ({
              uri: photo.uri,
              capturedAt: extractCaptureMeta(photo.exif).capturedAt,
            })),
          );
        }
      }
      let checks = 0;
      for (const { uri, capturedAt } of sources) {
        if (!session.isOwnerCurrent()) return;
        const localId = randomUUID();
        const path = await persistArtworkPhoto(source === "library" ? await shrinkLibraryPhoto(uri) : uri, localId);
        if (!session.isOwnerCurrent()) return;
        // Each recognition check is a full identify round trip; past the cap, full views wait for the user's confirmation instead.
        const check = kind === "full" && checks < MAX_CHECKS_PER_BATCH;
        const photo: DraftPhoto = {
          localId,
          path,
          kind,
          capturedAt,
          ...(kind === "full" ? { review: check ? "checking" : "uncertain" } : {}),
        };
        // Persist each photo before asking the camera for another one.
        update((stored) => [...stored, photo]);
        if (check) {
          checks++;
          const target = savedId ? await getSavedWork(savedId, owner) : undefined;
          const result = await checkAlbumPhoto(photo, target?.objectId ?? objectId);
          if (!session.isOwnerCurrent()) return;
          // Keeping the photo or changing its type meanwhile settled the review.
          updatePhoto(localId, (current) => (current.review ? { ...current, ...result } : current));
        }
      }
      setSelected(readPhotoDraft(owner, draftId).find((photo) => photo.review)?.localId);
    } catch (error) {
      reportError(error, "capture.add_photo", { data: { source } });
      setError("Could not add this photo. Try again.");
    } finally {
      finish();
      setPhotos((current) => current.map(settleInterruptedCheck));
    }
  }
  const saveCapture = input?.capture;
  const disclosed = useDisclosedContribution(saveCapture, savedId ? undefined : input?.contribution);
  // The visit's day is the scan's, as the context chip shows it; an added photo's own date (a library pick may be weeks old) does not move it.
  const contextCapturedAt = saveCapture?.capturedAt ?? photos[0]?.capturedAt;
  // The same choice the context chip shows, so a separate save lands in the visit the chip names. A save kept out of a
  // visit open elsewhere keeps its museum, as the artwork's own save does. Undefined when the person cancels.
  function sessionVisit(): Promise<{ id?: string; venueId?: Id<"museums"> } | undefined> {
    return withEndVisitPrompt(async (withoutVisit) => {
      const session = readPhotoSession(owner, draftId);
      const choice = captureVisitChoice(
        {
          visitLocalId: visitId,
          venueId: saveCapture?.venueId,
          capturedAt: contextCapturedAt,
        },
        session,
      );
      if (choice.kind === "venue") {
        if (withoutVisit) return { venueId: choice.venueId };
        return { id: (await visitForSave(choice.venueId, contextCapturedAt ?? Date.now())).localId };
      }
      return { id: choice.kind === "visit" ? choice.localId : undefined };
    });
  }
  async function done() {
    if (busyRef.current || newArtwork.completion) return;
    if (hasUnreviewedPhotos(photos)) {
      setError("Review the unconfirmed photos before saving.");
      return;
    }
    begin("saving");
    const session = captureOwner();
    try {
      if (savedId) {
        if (photos.length === 0) return;
        const selected = await sessionVisit();
        if (!selected) return;
        const selectedVisitId = selected.id;
        if (selectedVisitId && !(await getVisit(selectedVisitId, owner))) throw new Error("Visit unavailable");
        if (!session.isOwnerCurrent()) return;
        saveArtworkSession(
          savedId,
          undefined,
          photos.map((photo) => ({
            ...photo,
            savedLocalId: savedId,
            visitLocalId: selectedVisitId,
          })),
          selectedVisitId,
          owner,
        );
        // An import started before this session may have added photos during the save.
        const unsaved = readPhotoDraft(owner, draftId).filter(
          (stored) => !photos.some((photo) => photo.localId === stored.localId),
        );
        if (unsaved.length > 0) writePhotoDraft(owner, draftId, unsaved);
        else clearPhotoDraft(owner, draftId);
        void keepPhotos(photos);
        showToast(photos.length === 1 ? "Photo added." : `${photos.length} photos added.`);
        router.back();
      } else {
        const input = readPhotoSession(owner, draftId).saveInput;
        if (!input) throw new Error("Capture unavailable");
        const capture = await getPendingScan(input.capture.localId, owner);
        if (!capture || !session.isOwnerCurrent()) {
          throw new Error("Capture unavailable");
        }
        await newArtwork.save({
          ...input,
          capture,
          contribution:
            disclosed && input.contribution?.scanId === disclosed.scanId ? { ...disclosed, capture } : undefined,
        });
      }
    } catch (error) {
      reportError(error, "capture.save_photos");
      setError("Could not save the photos. Your draft is still here.");
    } finally {
      finish();
    }
  }
  async function saveSeparately(photo: DraftPhoto) {
    if (!begin("separating")) return;
    const session = captureOwner();
    try {
      const existing = photo.recognized
        ? (await listSavedWorks(owner)).find((work) => work.objectId === photo.recognized!.objectId)
        : undefined;
      const selected = await sessionVisit();
      if (!selected) return;
      const selectedVisitId = selected.id;
      const visit = selectedVisitId ? await getVisit(selectedVisitId, owner) : undefined;
      if (selectedVisitId && !visit) throw new Error("Visit unavailable");
      const venueId = visit?.venueId ?? selected.venueId;
      const venueName = visit?.venueName ?? (venueId ? await venueNameById(venueId) : undefined);
      if (!session.isOwnerCurrent()) return;
      const id = existing?.localId ?? randomUUID();
      saveArtworkSession(
        id,
        existing
          ? undefined
          : {
              localId: id,
              title: photo.recognized?.title ?? "Unidentified artwork",
              artist: photo.recognized?.artist ?? "",
              objectId: photo.recognized?.objectId,
              artworkId: photo.recognized?.artworkId,
              savedAt: photo.capturedAt,
              photoPath: photo.path,
              cropPath: photo.path,
              visitLocalId: visit?.localId,
              venueId,
              venueName,
            },
        [
          {
            localId: photo.localId,
            path: photo.path,
            kind: photo.kind,
            capturedAt: photo.capturedAt,
            savedLocalId: id,
            visitLocalId: visit?.localId,
            caption: photo.caption,
          },
        ],
        visit?.localId,
        owner,
      );
      void keepPhotos([photo]);
      update((stored) => stored.filter((row) => row.localId !== photo.localId));
      setSelected(undefined);
    } catch (error) {
      reportError(error, "capture.save_separate_photo");
      setError("Could not save this photo separately. Your draft is still here.");
    } finally {
      finish();
    }
  }
  const photoCount = photos.length + (savedId ? 0 : 1);
  const artist = target?.artist || input?.draft.artist;
  const message = error || newArtwork.error || camera.error;
  return (
    <SafeAreaScrollView
      style={styles.screen}
      contentContainerStyle={styles.page}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen options={{ title: "Add Photos" }} />
      <View style={styles.target}>
        <View style={styles.identity}>
          <SavedWorkImage
            path={target?.cropPath ?? input?.capture.cropPath ?? null}
            title={target?.title ?? title ?? "Artwork"}
            contain
            style={{ width: 48, height: 56 }}
          />
          <View style={{ flex: 1, gap: 3 }}>
            <ThemedText style={{ fontSize: 16, fontWeight: "600" }}>
              {target?.title || title || "Unidentified artwork"}
            </ThemedText>
            {artist && (
              <ThemedText type="small" style={styles.hint}>
                {artist}
              </ThemedText>
            )}
          </View>
        </View>
        <CaptureContextButton
          variant="row"
          capture={{
            photoPath: draftId,
            visitLocalId: visitId,
            venueId: saveCapture?.venueId,
            capturedAt: contextCapturedAt,
          }}
          disabled={busy}
        />
      </View>
      <PhotoTypePicker
        label={currentPhoto ? "Photo type" : "Next photo type"}
        value={currentPhoto?.kind ?? kind}
        disabled={busy}
        onChange={(value) =>
          currentPhoto ? updatePhoto(currentPhoto.localId, (photo) => withPhotoKind(photo, value)) : setKind(value)
        }
      />
      {currentPhoto ? (
        <LoadingImage
          uri={captureFileUri(currentPhoto.path)}
          label="Selected artwork photo"
          thumbnail
          style={{ width: width - 2 * PanelLayout.paddingHorizontal, height: 200 }}
          contentFit="contain"
        />
      ) : (
        <CameraPermission
          compact
          onImport={() => void acquire("library")}
          importBusy={operation === "library"}
          importBusyLabel={addingLabel}
          importDisabled={busy || room <= 0}
          loading={active && !camera.ready && !camera.error && !busy}
        >
          <Sentry.Mask style={styles.camera}>
            <TapToFocusCamera
              outputs={[output]}
              isActive={active}
              resizeMode="cover"
              orientationSource="interface"
              onStarted={camera.started}
              onStopped={camera.stopped}
              onError={(error) => {
                reportError(error, "camera.start", {
                  data: { screen: "add_photos" },
                });
                camera.failed("Camera unavailable. Add photos from your library.");
              }}
            />
          </Sentry.Mask>
          <GalleryButton
            label="Take photo"
            icon="camera"
            variant="filled"
            fullWidth
            busy={operation === "camera"}
            busyLabel={addingLabel}
            disabled={!camera.ready || busy || room <= 0}
            onPress={() => {
              void acquire("camera");
            }}
          />
        </CameraPermission>
      )}
      {currentPhoto ? (
        <View style={{ ...GroupedPanel, gap: Spacing.two }}>
          {!!currentPhoto.review && (
            <View
              style={{
                gap: 8,
                padding: 16,
                backgroundColor: Gallery.fill,
                borderLeftWidth: 3,
                borderLeftColor: Gallery.warning,
              }}
            >
              {currentPhoto.review === "checking" && busy ? (
                <LoadingRing accessibilityLabel="Checking this photo…" />
              ) : (
                <ThemedText themeColor="warning">
                  {currentPhoto.review === "conflict"
                    ? `This looks like ${currentPhoto.recognized?.title ?? "a different artwork"}.`
                    : "We couldn’t confirm that this is the same artwork."}
                </ThemedText>
              )}
              <GalleryButton
                label="Keep with this artwork"
                disabled={busy}
                onPress={() => updatePhoto(currentPhoto.localId, keepPhoto)}
              />
              <GalleryButton
                label="Save as a separate artwork"
                busy={operation === "separating"}
                busyLabel="Saving separately…"
                disabled={busy}
                onPress={() => {
                  void saveSeparately(currentPhoto);
                }}
              />
            </View>
          )}
          <PhotoCaption
            compact
            editable={!busy}
            value={currentPhoto.caption ?? ""}
            onChangeText={(caption) => updatePhoto(currentPhoto.localId, (photo) => ({ ...photo, caption }))}
          />
          <View style={[styles.row, fontScale >= 1.5 && styles.stacked]}>
            <GalleryButton label="Back to camera" disabled={busy} onPress={() => setSelected(undefined)} />
            <GalleryButton
              label="Remove photo"
              disabled={busy}
              destructive
              onPress={() => {
                if (removed) void removeUnreferencedPhotos([removed.path]);
                setRemoved(currentPhoto);
                update((stored) => stored.filter((photo) => photo.localId !== currentPhoto.localId));
                setSelected(undefined);
              }}
            />
          </View>
        </View>
      ) : null}
      {photos.length > 0 && (
        <View style={styles.filmstrip}>
          <ScrollView horizontal style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 8 }}>
            {photos.map((photo, i) => (
              <MotionPressable
                key={photo.localId}
                accessibilityRole="button"
                accessibilityLabel={`Review ${photo.kind} photo ${i + 1}`}
                accessibilityState={{
                  selected: selected === photo.localId,
                  disabled: busy,
                }}
                disabled={busy}
                onPress={() => setSelected(photo.localId)}
                style={[
                  styles.thumb,
                  selected === photo.localId && {
                    borderColor: Gallery.accent,
                    backgroundColor: Gallery.surface,
                  },
                ]}
              >
                <LoadingImage
                  uri={captureFileUri(photo.path)}
                  label={`${photo.kind} photo`}
                  thumbnail
                  style={{ width: 58, height: 58 }}
                />
                <ThemedText type="small" style={styles.thumbLabel}>
                  {photo.kind}
                </ThemedText>
              </MotionPressable>
            ))}
          </ScrollView>
          <ThemedText type="small" style={styles.hint}>
            {photos.length} new {photos.length === 1 ? "photo" : "photos"}
          </ThemedText>
        </View>
      )}
      {room <= 0 && (
        <ThemedText themeColor="warning">
          {room < 0 && photos.length > 0
            ? `An artwork holds 100 photos. Remove ${-room} to save.`
            : "Photo limit reached. Remove a photo to add another."}
        </ThemedText>
      )}
      {removed && (
        <GalleryButton
          label="Photo removed · Undo"
          disabled={busy}
          onPress={() => {
            update((stored) => [...stored, removed]);
            setRemoved(undefined);
          }}
        />
      )}
      {message && (
        <ThemedText accessibilityRole="alert" style={{ color: Gallery.destructive }}>
          {message}
        </ThemedText>
      )}
      {photoCount > 0 && (
        <GalleryButton
          label={`Save ${photoCount} ${photoCount === 1 ? "photo" : "photos"}`}
          variant="filled"
          fullWidth
          busy={operation === "saving"}
          busyLabel="Saving photos…"
          disabled={busy || !photoCount || room < 0 || hasUnreviewedPhotos(photos)}
          onPress={() => {
            void done();
          }}
        />
      )}
      <ThemedText style={[styles.hint, { textAlign: "center" }]}>
        {disclosed ? SHARING_NOTICE : "Only you can see these photos."}
      </ThemedText>
    </SafeAreaScrollView>
  );
}
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Gallery.groupedBackground },
  page: { ...PanelLayout, flexGrow: 1, paddingTop: Spacing.two, paddingBottom: Spacing.five },
  target: { ...GroupedPanel, paddingBottom: Spacing.one },
  identity: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.compact,
    paddingBottom: Spacing.compact,
    borderBottomColor: Gallery.separator,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  filmstrip: { flexDirection: "row", alignItems: "center", gap: Spacing.two, flexWrap: "wrap" },
  hint: { color: Gallery.muted },
  camera: {
    width: "100%",
    aspectRatio: 1,
    overflow: "hidden",
    backgroundColor: Gallery.fill,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  stacked: { flexDirection: "column", alignItems: "stretch" },
  thumb: {
    borderWidth: 2,
    borderColor: "transparent",
    borderRadius: 2,
    overflow: "hidden",
  },
  thumbLabel: { textAlign: "center", color: Gallery.ink, paddingVertical: 4 },
});
