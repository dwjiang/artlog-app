import { Host, Switch } from "@expo/ui";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { AppState, StyleSheet, TextInput, View } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { MotionPressable } from "@/components/motion-pressable";
import { useRichTextInput } from "@/components/social/rich-text-input";
import { TaggedText } from "@/components/social/tagged-text";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, Radius, Spacing } from "@/constants/theme";
import { patchVisit } from "@/db/repos/visits";
import type { Visit } from "@/db/schema";
import { getLocalOwner } from "@/lib/account/owner-store";
import { requestCollectionSync } from "@/lib/account/sync-events";
import { reportError } from "@/lib/observability";
import { showErrorToast } from "@/lib/ui/toast";
import { LIMITS } from "@/shared/journal/limits";
import { socialErrorMessage } from "@/shared/social/errors";

import type { Id } from "../../../convex/_generated/dataModel";
import { visitStyles as styles } from "./visit-ui";

type NotesVisit = Pick<Visit, "localId" | "owner" | "reflection" | "visibility">;
export type VisitNotesHandle = { save: () => Promise<boolean>; text: () => string };
type VisitNotesProps = {
  visit: NotesVisit;
  /** Saves as the person types and on blur; off, the field stays open and saves only through the handle. */
  autoSave?: boolean;
  editable?: boolean;
  grouped?: boolean;
  sharing?: { included: boolean; onChange: (included: boolean) => void };
  /** The friends picked for Went with, who lead the people offered for an @mention. */
  companionIds?: readonly Id<"profiles">[];
  /** Hears each edit to the note, as `useNoteEdited` does for a parent that holds the note for its own Save. */
  onDraftChange?: (text: string) => void;
  ref?: Ref<VisitNotesHandle>;
};
type NoteDraft = {
  localId: string;
  owner: string;
  text: string;
  savedText: string;
  unsynced: boolean;
  focused: boolean;
  timer?: ReturnType<typeof setTimeout>;
  writes: Promise<boolean>;
  pending: number;
  onResult: (error?: string) => void;
};

// Typing pauses save locally only: every sync request spends a rate-limited round trip, so blur, background and close push the note.
function persist(note: NoteDraft, sync = true) {
  clearTimeout(note.timer);
  const { text } = note;
  if (!note.pending && text === note.savedText && !(sync && note.unsynced)) {
    return Promise.resolve(true);
  }
  note.pending++;
  // A slower earlier save must not overwrite the latest draft.
  note.writes = note.writes.then(async () => {
    try {
      if (text !== note.savedText) {
        await patchVisit(note.localId, { reflection: text.trim() || null }, note.owner, { sync });
        note.savedText = text;
        note.unsynced = !sync;
      } else if (sync && note.unsynced) {
        requestCollectionSync();
        note.unsynced = false;
      }
      note.onResult();
      return true;
    } catch (cause) {
      reportError(cause, "visit.note.save");
      // A write queued behind this one retries the newest text and reports for both.
      if (note.pending === 1) note.onResult(socialErrorMessage(cause) ?? "Your note could not be saved. Try again.");
      return false;
    } finally {
      note.pending--;
    }
  });
  return note.writes;
}

/** Whether a held note's draft differs from the reflection saved on the visit; spread `onDraftChange` on `VisitNotes`. */
export function useNoteEdited(reflection: string | null) {
  const [draft, setDraft] = useState<string>();
  return { noteEdited: draft !== undefined && draft.trim() !== (reflection ?? "").trim(), onDraftChange: setDraft };
}

export function VisitNotes({ visit, ...props }: VisitNotesProps) {
  return <NoteField key={`${visit.owner}:${visit.localId}`} visit={visit} {...props} />;
}

function NoteField({
  visit,
  autoSave = true,
  editable = true,
  grouped = false,
  sharing,
  companionIds = [],
  onDraftChange,
  ref,
}: VisitNotesProps) {
  const [draft, setDraft] = useState(visit.reflection ?? "");
  const [editing, setEditing] = useState(!autoSave);
  const [error, setError] = useState<string>();
  const latest = useRef<NoteDraft>({
    localId: visit.localId,
    owner: visit.owner,
    text: visit.reflection ?? "",
    savedText: visit.reflection ?? "",
    unsynced: false,
    focused: false,
    writes: Promise.resolve(true),
    pending: 0,
    onResult: setError,
  });
  useImperativeHandle(ref, () => ({ save: () => persist(latest.current), text: () => latest.current.text }), []);

  useEffect(() => {
    const note = latest.current;
    note.onResult = setError;
    const subscription = autoSave
      ? AppState.addEventListener("change", (state) => {
          if (state !== "active") void persist(note);
        })
      : undefined;
    return () => {
      subscription?.remove();
      // With the field gone, only a toast can say the note didn't save; a note left behind by an owner change stays quiet.
      note.onResult = (error) => {
        if (error && getLocalOwner() === note.owner) {
          showErrorToast("Couldn’t save your note.", () => void persist(note));
        }
      };
      clearTimeout(note.timer);
      if (autoSave) void persist(note);
    };
  }, [autoSave]);
  useFocusEffect(
    useCallback(
      () => () => {
        if (autoSave) void persist(latest.current);
      },
      [autoSave],
    ),
  );
  const shareForm = sharing !== undefined;
  useEffect(() => {
    const note = latest.current;
    // A sharing conflict can hide the focused field before iOS delivers its blur.
    if ((!note.focused || shareForm) && note.text === note.savedText) {
      note.text = note.savedText = visit.reflection ?? "";
      setDraft(note.text);
    }
  }, [visit.reflection, shareForm]);

  const change = (text: string) => {
    const note = latest.current;
    note.text = text;
    setDraft(text);
    onDraftChange?.(text);
    clearTimeout(note.timer);
    if (autoSave) {
      note.timer = setTimeout(() => {
        void persist(note, false);
      }, 500);
    }
  };
  const tagging = useRichTextInput({
    text: draft,
    onChangeText: change,
    maxLength: LIMITS.note,
    editable,
    place: { kind: "visit", audience: visit.visibility, companionIds: [...companionIds] },
    docked: true,
  });

  return (
    <View style={{ gap: 8 }}>
      <View style={notes.header}>
        {sharing ? (
          <Host
            matchContents={{ vertical: true }}
            colorScheme="light"
            seedColor={Gallery.accent}
            style={{ width: "100%" }}
          >
            <Switch
              label="Include visit note"
              value={sharing.included}
              onValueChange={sharing.onChange}
              disabled={!editable}
            />
          </Host>
        ) : (
          <Text accessibilityRole="header" style={grouped ? notes.title : styles.eyebrow}>
            Notes
          </Text>
        )}
        {autoSave && (
          <GalleryButton
            label={editing ? "Done" : draft ? "Edit" : "Add"}
            accessibilityLabel={editing ? "Save note" : draft ? "Edit note" : "Add a note"}
            disabled={!editable}
            onPress={() => {
              if (editing) void persist(latest.current);
              setEditing(!editing);
            }}
          />
        )}
      </View>
      {sharing && !sharing.included ? (
        <Text style={styles.caption}>Your note and any edits stay in your journal.</Text>
      ) : editing ? (
        <>
          <TextInput
            keyboardAppearance="light"
            selectionColor={Gallery.accent}
            placeholderTextColor={Gallery.muted}
            accessibilityLabel="Notes"
            placeholder="Add a note about this visit…"
            onFocus={() => {
              latest.current.focused = true;
            }}
            {...tagging.inputProps}
            onBlur={() => {
              latest.current.focused = false;
              if (autoSave) void persist(latest.current);
            }}
            autoFocus={autoSave}
            multiline
            style={[styles.input, styles.reflection, grouped && notes.card]}
          />
          {tagging.suggestions}
        </>
      ) : draft ? (
        <TaggedText selectable style={[styles.body, grouped && notes.card]}>
          {draft}
        </TaggedText>
      ) : (
        // The empty card reads as a text box, so it opens the editor like Add does.
        <MotionPressable
          accessibilityRole="button"
          accessibilityHint="Adds a note"
          disabled={!editable}
          onPress={() => setEditing(true)}
        >
          <Text style={[styles.caption, grouped && notes.card]}>No notes yet.</Text>
        </MotionPressable>
      )}
      {error && (
        <View>
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
          {autoSave && (
            <GalleryButton
              label="Retry save"
              onPress={() => {
                void persist(latest.current);
              }}
            />
          )}
        </View>
      )}
    </View>
  );
}

const notes = StyleSheet.create({
  title: { fontSize: 20, lineHeight: 25, fontWeight: "600", color: Gallery.ink },
  card: {
    borderWidth: 0,
    borderRadius: Radius.panel,
    backgroundColor: Gallery.surface,
    padding: Spacing.three,
    minHeight: 104,
    fontSize: 17,
    lineHeight: 24,
  },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 44 },
});
