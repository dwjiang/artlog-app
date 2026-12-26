import { Host, TextInput } from "@expo/ui";
import { useNativeState } from "@expo/ui/swift-ui";
import { accessibilityLabel, font, frame } from "@expo/ui/swift-ui/modifiers";
import { useImperativeHandle, useState, type Ref } from "react";
import { StyleSheet, View } from "react-native";

import { ThemedText } from "@/components/themed-text";
import { Gallery, Spacing } from "@/constants/theme";

export type FieldInputRef = { getText: () => string };

type FieldInputProps = {
  ref?: Ref<FieldInputRef>;
  label: string;
  defaultValue: string;
  editable: boolean;
  autoCapitalize: "none" | "words" | "sentences";
  onChangeText: (value: string) => void;
  onFocus?: () => void;
  /** Existing longer values are preserved and may be corrected or shortened. */
  maxLength?: number;
  last?: boolean;
};

// The native field cuts text at `maxLength` itself, but its state can hold the longer text for a moment before it does.
function limitTextLength(value: string, maxLength?: number) {
  if (maxLength === undefined || value.length <= maxLength) return value;
  const last = value.charCodeAt(maxLength - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? maxLength - 1 : maxLength;
  return value.slice(0, end);
}

export function FieldInput({
  ref,
  label,
  defaultValue,
  editable,
  autoCapitalize,
  onChangeText,
  onFocus,
  maxLength: typingLimit,
  last,
}: FieldInputProps) {
  const [focused, setFocused] = useState(false);
  // `defaultValue` follows the draft. A limit that shrank with each deletion would cut the end off when a letter is retyped.
  const [longest, setLongest] = useState(defaultValue.length);
  if (typingLimit !== undefined && longest > typingLimit && defaultValue.length <= typingLimit) setLongest(typingLimit);
  const maxLength = typingLimit === undefined ? undefined : Math.max(typingLimit, longest);
  const text = useNativeState(defaultValue);
  useImperativeHandle(ref, () => ({ getText: () => limitTextLength(text.get(), maxLength) }), [text, maxLength]);
  return (
    <View style={[styles.row, !last && styles.separator]}>
      <ThemedText variant="metadata" style={{ color: focused ? Gallery.accent : Gallery.muted }}>
        {label}
      </ThemedText>
      <Host matchContents={{ vertical: true }} colorScheme="light" style={styles.host}>
        <TextInput
          value={text}
          placeholder={`Add ${label.toLowerCase()}…`}
          editable={editable}
          autoCapitalize={autoCapitalize}
          multiline
          maxLength={maxLength}
          selectionColor={Gallery.accent}
          placeholderTextColor={Gallery.muted}
          textStyle={{ color: Gallery.ink }}
          modifiers={[
            font({ textStyle: "body" }),
            accessibilityLabel(label),
            frame({ maxWidth: Infinity, minHeight: 44, alignment: "leading" }),
          ]}
          onFocus={() => {
            setFocused(true);
            onFocus?.();
          }}
          onBlur={() => {
            setFocused(false);
            const latest = limitTextLength(text.get(), maxLength);
            // SwiftUI can keep a keystroke whose change event never reached JavaScript; leaving the field hands it over.
            if (latest !== defaultValue) onChangeText(latest);
          }}
          onChangeText={(value) => onChangeText(limitTextLength(value, maxLength))}
        />
      </Host>
    </View>
  );
}

const styles = StyleSheet.create({
  host: { width: "100%" },
  row: { paddingTop: Spacing.two },
  separator: { borderBottomColor: Gallery.separator, borderBottomWidth: StyleSheet.hairlineWidth },
});
