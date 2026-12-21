import { TextInput, type TextInputProps } from "react-native";

import { ThemedText } from "@/components/themed-text";
import { Gallery } from "@/constants/theme";
import type { PhotoKind } from "@/shared/collection/album";

import { NativeSegmentedPicker } from "./native-segmented-picker";

export function PhotoTypePicker({
  label = "Photo type",
  value,
  disabled,
  onChange,
}: {
  label?: string;
  value: PhotoKind;
  disabled?: boolean;
  onChange: (value: PhotoKind) => void;
}) {
  return (
    <NativeSegmentedPicker<PhotoKind>
      grouped
      label={label}
      value={value}
      disabled={disabled}
      options={[
        { value: "full", label: "Full view" },
        { value: "detail", label: "Detail" },
        { value: "label", label: "Label" },
      ]}
      onChange={onChange}
    />
  );
}

export function PhotoCaption({ compact, ...props }: TextInputProps & { compact?: boolean }) {
  return (
    <>
      <ThemedText variant="section" accessibilityRole="header">
        {compact ? "Private caption" : "Photo caption"}
      </ThemedText>
      <TextInput
        accessibilityLabel="Photo caption"
        placeholder={compact ? "Add a private caption" : "Add a caption…"}
        placeholderTextColor={Gallery.muted}
        selectionColor={Gallery.accent}
        keyboardAppearance="light"
        multiline
        maxLength={2000}
        style={{
          padding: 0,
          minHeight: compact ? 44 : 90,
          color: Gallery.ink,
          fontSize: 17,
          lineHeight: 25,
        }}
        {...props}
      />
    </>
  );
}
