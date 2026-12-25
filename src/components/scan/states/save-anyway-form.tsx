import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { CapturePhotosButton } from "@/components/scan/capture-photos-button";
import { FieldsForm, useFieldsForm } from "@/components/scan/result/fields-form";
import { SaveBar } from "@/components/scan/result/save-bar";
import { GroupedPanel, Spacing } from "@/constants/theme";
import type { SaveResultInput } from "@/lib/result/save";
import { canSave, draftChanged, draftFromCandidate, type SnapshotDraft } from "@/lib/result/snapshot";

type SaveAnywayFormProps = {
  status?: ReactNode;
  secondary?: boolean;
  disabled?: boolean;
  /** Opens the detail fields at once, for a card the person reached by asking to enter details. */
  initiallyEditing?: boolean;
  captureInput?: Omit<SaveResultInput, "draft">;
  saving: boolean;
  savedId?: string;
  saveError?: string;
  onSave: (draft: SnapshotDraft) => void;
  onViewSaved: () => void;
  onDraftChange?: (hasDraft: boolean) => void;
};

/** Blank fields for a card that names no work yet; the title the user types is what gets saved. */
export function SaveAnywayForm({
  status,
  secondary,
  disabled: blocked = false,
  initiallyEditing = false,
  captureInput,
  saving,
  savedId,
  saveError,
  onSave,
  onViewSaved,
  onDraftChange,
}: SaveAnywayFormProps) {
  const [blank] = useState(() => draftFromCandidate());
  const { draft, formProps, readDraft } = useFieldsForm(blank, (next) => onDraftChange?.(draftChanged(next, blank)));
  const [editing, setEditing] = useState(initiallyEditing);
  const editable = !blocked && !saving && !savedId;
  const changed = draftChanged(draft, blank);
  const saveBar = (
    <SaveBar
      saveLabel={changed ? "Save to collection" : "Save photo for later"}
      secondary={secondary && !editing && !changed}
      canSave={canSave(draft)}
      disabled={blocked}
      saving={saving}
      savedId={savedId}
      error={saveError}
      onSave={() => onSave(readDraft())}
      onViewSaved={onViewSaved}
    />
  );
  const detailsButton = editable && (
    <GalleryButton
      label={editing ? "Hide details" : "Add details (optional)"}
      onPress={() => {
        if (editing) readDraft();
        setEditing(!editing);
      }}
    />
  );
  const photosButton = captureInput && editable && (
    <CapturePhotosButton input={captureInput} disabled={saving || !canSave(draft)} readDraft={readDraft} />
  );
  return (
    <>
      {status ? (
        <View style={styles.card}>
          {status}
          {!editing && saveBar}
        </View>
      ) : !editing ? (
        saveBar
      ) : null}
      {!editing && editable && (
        <View style={styles.links}>
          {detailsButton}
          {photosButton}
        </View>
      )}
      {editing && detailsButton}
      {editing && <FieldsForm {...formProps} editable={editable} />}
      {editing && photosButton}
      {editing && saveBar}
    </>
  );
}

const styles = StyleSheet.create({
  card: { ...GroupedPanel, gap: Spacing.compact },
  links: {
    flexDirection: "row",
    justifyContent: "space-between",
    flexWrap: "wrap",
    paddingHorizontal: Spacing.two,
  },
});
