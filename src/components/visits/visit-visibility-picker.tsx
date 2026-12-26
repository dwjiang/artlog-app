import { View } from "react-native";

import { ChoiceMenu } from "@/components/choice-menu";
import { NativeSegmentedPicker } from "@/components/collection/native-segmented-picker";
import { ThemedText as Text } from "@/components/themed-text";
import type { VisitVisibility } from "@/shared/journal/contracts";

import { visitStyles } from "./visit-ui";

export const VISIT_VISIBILITY = {
  private: { label: "Private", icon: "lock" },
  friends: { label: "Friends", icon: "person.2" },
  public: { label: "Public", icon: "globe" },
} as const;

export const VISIBILITY_OPTIONS = (["private", "friends", "public"] as const).map((value) => ({
  value,
  label: VISIT_VISIBILITY[value].label,
}));
const LABEL = "Visibility";

export function VisitVisibilityPicker({
  value,
  onChange,
  disabled,
  note,
}: {
  value: VisitVisibility;
  onChange: (value: VisitVisibility) => void;
  disabled?: boolean;
  note?: string;
}) {
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={visitStyles.heading}>
        Visibility
      </Text>
      <NativeSegmentedPicker
        grouped
        label={LABEL}
        value={value}
        onChange={onChange}
        disabled={disabled}
        options={VISIBILITY_OPTIONS}
      />
      {note && <Text style={visitStyles.caption}>{note}</Text>}
    </View>
  );
}

export type VisitAudienceFilterValue = VisitVisibility | "all";

export function VisitAudienceFilter({
  value,
  choices,
  onChange,
}: {
  value: VisitAudienceFilterValue;
  choices: readonly VisitVisibility[];
  onChange: (value: VisitAudienceFilterValue) => void;
}) {
  return (
    <ChoiceMenu
      label={LABEL}
      value={value}
      onChange={onChange}
      options={[
        { value: "all", label: "All Visits" },
        ...VISIBILITY_OPTIONS.filter((option) => choices.includes(option.value)),
      ]}
    />
  );
}
