import type { Ref } from "react";
import { View, type TextInputInstance } from "react-native";

import { SearchField } from "@/components/search-field";
import { ThemedText } from "@/components/themed-text";
import { GroupedPanel } from "@/constants/theme";
import { LIMITS } from "@/shared/journal/limits";

export function MuseumSearchField({
  inputRef,
  heading,
  value,
  onChange,
  disabled,
}: {
  inputRef?: Ref<TextInputInstance>;
  heading?: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <View style={{ ...GroupedPanel, gap: 10 }}>
      {heading && (
        <ThemedText accessibilityRole="header" variant="section">
          {heading}
        </ThemedText>
      )}
      <SearchField
        inputRef={inputRef}
        label="Search museums"
        placeholder="Museum or city"
        value={value}
        maxLength={LIMITS.searchMax}
        editable={!disabled}
        variant="capsule"
        showLabel={false}
        onChange={onChange}
        onClear={() => onChange("")}
      />
    </View>
  );
}
