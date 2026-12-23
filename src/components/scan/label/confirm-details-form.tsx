import type { ReactNode } from "react";
import { StyleSheet } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { SourceChip } from "@/components/scan/result/source-chip";
import { ThemedText } from "@/components/themed-text";
import { ThemedView } from "@/components/themed-view";
import { Gallery, PanelLayout, Radius, Spacing } from "@/constants/theme";
import { toConfirmedFields, type LabelFormState } from "@/lib/label/fields";

import type { LabelFieldName, LabelWarning } from "../../../../convex/lib/validators";
import { VerifiedFieldsForm } from "./verified-fields-form";

export const CONFIRM_BUTTON = "Confirm details";

export type ConfirmDetailsFormProps = {
  form: LabelFormState;
  /** Where a label reading came from, and a page that backs it up; typed details have none. */
  source?: { label: string; page?: { label: string; url: string } };
  warnings?: LabelWarning[];
  /** Remounts the fields when the reading behind them changes. */
  formKey?: string | number;
  confirming: boolean;
  disabled?: boolean;
  confirmDisabled?: boolean;
  error?: string;
  /** Catalogue works these details name, offered before the owner confirms the details as their own. */
  matches?: ReactNode;
  children?: ReactNode;
  onChange: (name: LabelFieldName, value: string) => void;
  onConfirm: () => void;
};

/** The owner's last look at a work's details before its result page names it. */
export function ConfirmDetailsForm({
  form,
  source,
  warnings = [],
  formKey,
  confirming,
  disabled = false,
  confirmDisabled = false,
  error,
  matches,
  children,
  onChange,
  onConfirm,
}: ConfirmDetailsFormProps) {
  const canConfirm = toConfirmedFields(form) !== null;
  return (
    <ThemedView style={styles.container}>
      <SafeAreaScrollView
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode="interactive"
        contentContainerStyle={styles.content}
      >
        {source && (
          <ThemedText type="small" style={styles.source}>
            {source.label}
          </ThemedText>
        )}
        <ThemedText type="title">Confirm artwork details</ThemedText>
        <ThemedText themeColor="textSecondary">
          {source ? "Edit anything that doesn’t look right." : "Add what you know about this work."}
        </ThemedText>
        {source?.page && <SourceChip {...source.page} />}
        {matches}
        <VerifiedFieldsForm
          key={formKey}
          state={form}
          warnings={warnings}
          editable={!confirming && !disabled}
          onChange={onChange}
        />
        <GalleryButton
          label={CONFIRM_BUTTON}
          variant="filled"
          fullWidth
          busy={confirming}
          busyLabel="Confirming…"
          disabled={!canConfirm || confirming || disabled || confirmDisabled}
          onPress={onConfirm}
        />
        {!canConfirm && (
          <ThemedText type="small" themeColor="textSecondary">
            Add a title to continue.
          </ThemedText>
        )}
        {error && (
          <ThemedText type="small" themeColor="error" accessibilityRole="alert">
            {error}
          </ThemedText>
        )}
        {children}
      </SafeAreaScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { ...PanelLayout, paddingTop: Spacing.two, paddingBottom: Spacing.five },
  source: {
    alignSelf: "flex-start",
    paddingVertical: Spacing.one,
    paddingHorizontal: Spacing.compact,
    borderRadius: Radius.full,
    overflow: "hidden",
    backgroundColor: Gallery.highlight,
    color: Gallery.accent,
  },
});
