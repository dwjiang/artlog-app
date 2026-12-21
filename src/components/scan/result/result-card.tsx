import { router, Stack } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ArtworkIdentity } from "@/components/artwork/artwork-identity";
import { ArtworkStory } from "@/components/artwork/artwork-story";
import { ListenActions } from "@/components/audio/listen-actions";
import { GalleryButton } from "@/components/collection/gallery-button";
import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { useCapturePhotos } from "@/components/scan/capture-photos-button";
import { ThemedText } from "@/components/themed-text";
import { Gallery, GroupedPanel, PanelLayout, PinnedFooterBorder, Spacing } from "@/constants/theme";
import { captureFileUri, scanDisplayPath } from "@/lib/files/photos";
import type { SaveResultInput } from "@/lib/result/save";
import {
  canSave,
  draftChanged,
  draftFromCandidate,
  draftFromConfirmed,
  type SnapshotDraft,
} from "@/lib/result/snapshot";
import type { ResultCandidate, ResultViewState } from "@/lib/result/state";
import { useSavedCopy } from "@/lib/result/use-saved-copy";
import { useHorizontalSafeAreaPadding } from "@/lib/ui/safe-area";
import { useLiftToasts } from "@/lib/ui/toast";
import { useLandscape } from "@/lib/ui/use-landscape";

import type { Id } from "../../../../convex/_generated/dataModel";
import { FieldsForm, useFieldsForm } from "./fields-form";
import { RunnerUps } from "./runner-ups";
import { LABEL_BUTTON, SaveBar } from "./save-bar";
import { ScanOptionsToolbar } from "./scan-options-toolbar";
import { TentativeOriginNotice } from "./tentative-origin-notice";

type ResultCardProps = {
  manual?: boolean;
  scanId?: Id<"scans">;
  captureInput?: Omit<SaveResultInput, "draft">;
  view: ResultViewState;
  saving: boolean;
  savedId?: string;
  saveError?: string;
  header: ReactNode;
  status: ReactNode;
  context?: ReactNode;
  visit?: ReactNode;
  onLabel: () => void;
  /** Opens the details screen for an unidentified, confirmed or linked card; without it, details are edited in place. */
  onEnterDetails?: () => void;
  onRetryDocent?: () => Promise<unknown>;
  /** Opens another match's preview; choosing it happens there. */
  onOpenMatch: (candidate: ResultCandidate) => void;
  /** Reports whether the draft now differs from the details this card opened with. */
  onDraftChange: (changed: boolean) => void;
  onAdjustCrop?: () => void;
  onSave: (draft: SnapshotDraft) => void;
  onSavePhoto: () => void;
  photoOnlyIfUnedited: boolean;
  saveNotice?: string;
  onViewSaved: () => void;
};

/** Keyed by the named work, so a new primary resets the draft while streamed prose leaves edits alone. */
export function ResultCard({
  manual = false,
  scanId,
  captureInput,
  view,
  saving,
  savedId,
  saveError,
  header,
  status,
  context,
  visit,
  onLabel,
  onEnterDetails,
  onRetryDocent,
  onOpenMatch,
  onDraftChange,
  onAdjustCrop,
  onSave,
  onSavePhoto,
  photoOnlyIfUnedited,
  saveNotice,
  onViewSaved,
}: ResultCardProps) {
  const [baseline] = useState(() =>
    view.confirmed ? draftFromConfirmed(view.confirmed.fields) : draftFromCandidate(view.primary),
  );
  const { draft, formProps, readDraft } = useFieldsForm(baseline, (next) =>
    onDraftChange(draftChanged(next, baseline)),
  );
  const [editingDetails, setEditingDetails] = useState(manual);
  const { bottom } = useSafeAreaInsets();
  // In landscape the photo sits beside the details, so the title opens above the save bar instead of under it.
  const landscape = useLandscape();
  const saveBarPadding = useHorizontalSafeAreaPadding(styles.save);
  const [saveBarHeight, setSaveBarHeight] = useState<number>();
  useLiftToasts(saveBarHeight, useIsFocused());
  const editable = !saving && !savedId;
  const named = view.kind === "confident" || view.kind === "confirmed";
  // Saving a work already in the collection adds this photo to it.
  const savedCopy = useSavedCopy(view, draft);
  // A work the owner picked from the other matches reads as named, without the story recognition would bring.
  const settled = named || !!view.picked;
  const attributed = !editingDetails && (view.kind !== "soft" || !!view.picked);
  const suggestions = editable && view.kind !== "confident" ? view.runnerUps : [];
  // A suggested work keeps its catalogue link while its details are corrected in place; a work the owner named
  // from a label or their details goes back to where they named it.
  const enterDetails =
    view.kind === "unidentified" || view.kind === "confirmed" || view.linked ? onEnterDetails : undefined;
  const photoOnly = (details: SnapshotDraft) => photoOnlyIfUnedited && !draftChanged(details, baseline);
  const savePhotoOnly = photoOnly(draft);
  const canSaveDetails = savePhotoOnly || canSave(draft);
  function readSaveDraft() {
    const latest = readDraft();
    return photoOnly(latest) ? null : latest;
  }
  const photos = useCapturePhotos({
    input: captureInput,
    disabled: !editable || !canSaveDetails,
    readDraft: readSaveDraft,
  });
  const details = (
    <>
      <ArtworkIdentity
        beforeTitle={status}
        title={
          view.kind === "soft" && !view.picked ? `Could this be ${draft.title}?` : draft.title || "Unidentified artwork"
        }
        artist={attributed ? draft.artist : undefined}
        date={attributed ? draft.date : undefined}
        medium={!editingDetails && settled ? draft.medium : undefined}
        institution={!editingDetails && settled ? draft.institution : undefined}
      >
        {named && view.primary?.artworkId && (
          <ListenActions
            artworkId={view.primary.artworkId}
            title={draft.title}
            artist={draft.artist}
            date={draft.date}
            scanId={captureInput?.scanId}
            savedId={savedId}
            imageUri={
              captureInput?.capture ? captureFileUri(scanDisplayPath(captureInput.capture.cropPath)) : undefined
            }
          />
        )}
        {!settled && !manual && (
          <>
            {view.kind === "soft" && (
              <ThemedText variant="secondary" themeColor="textSecondary">
                Possible artist · {draft.artist || "Unknown"}
              </ThemedText>
            )}
            <ThemedText themeColor="textSecondary">
              {view.primary
                ? "This match needs a closer look. Scan the museum label to check the details, or keep your photo for later."
                : "No match yet. Scan the museum label, or save the photo and add details later."}
            </ThemedText>
            <GalleryButton
              label={LABEL_BUTTON}
              icon="text.viewfinder"
              fullWidth
              variant="filled"
              tone="highlight"
              disabled={!editable}
              onPress={onLabel}
            />
          </>
        )}
      </ArtworkIdentity>
      {view.primary?.identityStatus === "tentative" && <TentativeOriginNotice />}
      {editingDetails && <FieldsForm {...formProps} editable={editable} />}
      {named && (
        <ArtworkStory
          artworkId={view.primary?.artworkId}
          docent={view.docent}
          factSheet={view.factSheet}
          status={view.docentStatus}
          onRetry={onRetryDocent}
          report={
            view.primary
              ? { kind: "docent", artworkId: view.primary.artworkId }
              : scanId && { kind: "scanDocent", scanId }
          }
        />
      )}
      {suggestions.length > 0 && (
        <View style={styles.section}>
          <ThemedText accessibilityRole="header" variant="section">
            Other possibilities
          </ThemedText>
          <RunnerUps candidates={suggestions} onOpen={onOpenMatch} />
        </View>
      )}
      {context}
    </>
  );
  return (
    <>
      <ScanOptionsToolbar
        onAdjustCrop={onAdjustCrop}
        trailing={
          editingDetails && (
            <Stack.Toolbar.Button
              variant="done"
              tintColor={Gallery.accent}
              disabled={!editable}
              onPress={() => {
                readDraft();
                setEditingDetails(false);
              }}
            >
              Done
            </Stack.Toolbar.Button>
          )
        }
      >
        {!editingDetails && (
          <Stack.Toolbar.MenuAction
            icon="pencil"
            disabled={!editable}
            onPress={enterDetails ?? (() => setEditingDetails(true))}
          >
            Edit Details
          </Stack.Toolbar.MenuAction>
        )}
        {(view.kind === "confident" || view.picked) && (
          <Stack.Toolbar.MenuAction icon="text.viewfinder" disabled={!editable} onPress={onLabel}>
            Scan the Label
          </Stack.Toolbar.MenuAction>
        )}
        <Stack.Toolbar.MenuAction
          icon="photo.badge.plus"
          subtitle={photos.photoCount > 1 ? `${photos.photoCount} photos` : undefined}
          disabled={photos.unavailable}
          onPress={photos.open}
        >
          Add Photos
        </Stack.Toolbar.MenuAction>
      </ScanOptionsToolbar>
      <SafeAreaScrollView
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode="interactive"
        contentContainerStyle={[styles.content, landscape && styles.columns]}
      >
        <View style={landscape && styles.aside}>{header}</View>
        <View style={[styles.details, landscape && styles.main]}>{details}</View>
      </SafeAreaScrollView>
      <View
        onLayout={(event) => setSaveBarHeight(event.nativeEvent.layout.height)}
        style={[
          styles.save,
          saveBarPadding,
          { paddingTop: visit && !savedId ? 0 : Spacing.two, paddingBottom: Math.max(12, bottom) },
        ]}
      >
        <SaveBar
          canSave={canSaveDetails}
          saving={saving}
          savedId={savedId}
          error={saveError}
          saveLabel={
            savePhotoOnly
              ? "Save photo for later"
              : savedCopy
                ? "Add this photo"
                : settled
                  ? "Save to collection"
                  : "Save with these details"
          }
          onSave={() => {
            const latest = readSaveDraft();
            return latest ? onSave(latest) : onSavePhoto();
          }}
          onViewSaved={onViewSaved}
          visit={visit}
          notice={saveNotice}
          onViewInCollection={
            savedCopy
              ? () => router.push({ pathname: "/saved/[savedId]", params: { savedId: savedCopy.localId } })
              : undefined
          }
        />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  content: {
    ...PanelLayout,
    // The result screen's loading view puts its photo here too, so the photo stays put when this card replaces it.
    paddingTop: Spacing.one,
    paddingBottom: Spacing.four,
  },
  columns: { flexDirection: "row", alignItems: "flex-start", gap: Spacing.content },
  aside: { width: "40%" },
  main: { flex: 1 },
  details: { gap: PanelLayout.gap },
  section: { ...GroupedPanel, gap: Spacing.compact },
  save: {
    paddingHorizontal: Spacing.three,
    ...PinnedFooterBorder,
    backgroundColor: Gallery.paper,
  },
});
