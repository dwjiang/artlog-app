import { useRef, useState } from "react";
import { View } from "react-native";

import { FieldInput, type FieldInputRef } from "@/components/scan/field-input";
import { GroupedPanel, Spacing } from "@/constants/theme";
import { SNAPSHOT_FIELDS, type SnapshotDraft, type SnapshotField } from "@/lib/result/snapshot";
import { LIMITS } from "@/shared/journal/limits";

export const FIELD_LABELS: Record<SnapshotField, string> = {
  title: "Title",
  artist: "Artist",
  date: "Date",
  medium: "Medium",
  institution: "Institution",
};

export type FieldsFormProps = {
  inputRef?: (field: SnapshotField, input: FieldInputRef | null) => void;
  draft: Omit<SnapshotDraft, "institution"> & { institution?: string };
  maxLength?: number;
  editable: boolean;
  onChange: (field: SnapshotField, value: string) => void;
  onFocus?: () => void;
};

export function useFieldsForm<T extends FieldsFormProps["draft"]>(initial: T, onEdit?: (draft: T) => void) {
  const [draft, setDraft] = useState(initial);
  const inputs = useRef<Partial<Record<SnapshotField, FieldInputRef | null>>>({});
  function update(next: T) {
    setDraft(next);
    onEdit?.(next);
  }
  function inputRef(field: SnapshotField, input: FieldInputRef | null) {
    inputs.current[field] = input;
  }
  function onChange(field: SnapshotField, value: string) {
    update({ ...draft, [field]: value });
  }
  // Toolbar actions can run before SwiftUI delivers the last change or blur.
  function readDraft() {
    const latest = { ...draft };
    for (const field of SNAPSHOT_FIELDS) {
      const input = inputs.current[field];
      if (input) latest[field] = input.getText();
    }
    if (SNAPSHOT_FIELDS.some((field) => latest[field] !== draft[field])) update(latest);
    return latest;
  }
  return { draft, readDraft, formProps: { draft, inputRef, onChange } };
}

export function FieldsForm({
  inputRef,
  draft,
  editable,
  onChange,
  onFocus,
  maxLength = LIMITS.typedDetail,
}: FieldsFormProps) {
  const fields = SNAPSHOT_FIELDS.filter((field) => draft[field] !== undefined);
  return (
    <View style={{ ...GroupedPanel, paddingVertical: Spacing.one }}>
      {fields.map((field, index) => (
        <FieldInput
          key={field}
          ref={(input) => inputRef?.(field, input)}
          label={FIELD_LABELS[field]}
          variant="row"
          last={index === fields.length - 1}
          defaultValue={draft[field] ?? ""}
          editable={editable}
          autoCapitalize={field === "date" ? "none" : "words"}
          maxLength={maxLength}
          onFocus={onFocus}
          onChangeText={(value) => onChange(field, value)}
        />
      ))}
    </View>
  );
}
