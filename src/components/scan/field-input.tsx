import { Host, Icon, Row, TextInput } from "@expo/ui";
import { useNativeState } from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  accessibilityLabel,
  background,
  clipShape,
  font,
  frame,
  padding,
  strokeBorder,
} from "@expo/ui/swift-ui/modifiers";
import { useEffect, useImperativeHandle, useState, type ComponentProps, type Ref } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { ThemedText } from "@/components/themed-text";
import { Gallery, Radius, Spacing } from "@/constants/theme";

export type FieldInputRef = { getText: () => string };

export type FieldInputProps = {
  ref?: Ref<FieldInputRef>;
  label: string;
  placeholder?: string;
  defaultValue: string;
  editable: boolean;
  autoCapitalize: "none" | "words" | "sentences";
  onChangeText: (value: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  /** Existing longer values are preserved and may be corrected or shortened. */
  maxLength?: number;
  numberOfLines?: number;
  variant?: "outlined" | "filled" | "row";
  last?: boolean;
  icon?: ComponentProps<typeof Icon>["name"];
  style?: StyleProp<ViewStyle>;
};

function limitTextLength(value: string, maxLength?: number) {
  "worklet";
  if (maxLength === undefined || value.length <= maxLength) return value;
  const last = value.charCodeAt(maxLength - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? maxLength - 1 : maxLength;
  return value.slice(0, end);
}

export function FieldInput({
  ref,
  label,
  placeholder,
  defaultValue,
  editable,
  autoCapitalize,
  onChangeText,
  onFocus,
  onBlur,
  maxLength: typingLimit,
  numberOfLines,
  variant = "outlined",
  last,
  icon,
  style,
}: FieldInputProps) {
  const [focused, setFocused] = useState(false);
  const maxLength = typingLimit === undefined ? undefined : Math.max(typingLimit, defaultValue.length);
  const text = useNativeState(defaultValue);
  useEffect(() => {
    if (maxLength === undefined) return;
    // SwiftUI counts graphemes; persistence counts UTF-16 units. Clamp on the UI thread before JS receives the edit.
    // oxlint-disable-next-line react/immutability -- Expo's native state listener uses a mutable setter.
    text.onChange = (value) => {
      "worklet";
      const limited = limitTextLength(value, maxLength);
      if (limited !== value) text.set(limited);
    };
    return () => {
      text.onChange = null;
    };
  }, [text, maxLength]);
  useImperativeHandle(ref, () => ({ getText: () => limitTextLength(text.get(), maxLength) }), [text, maxLength]);
  const row = variant === "row";
  const filled = variant === "filled";
  const hasRow = filled || !!icon;
  // Inset native strokes preserve rounded corners without shifting the Host's initial layout.
  const boxModifiers = [
    padding(filled ? { all: Spacing.three } : { horizontal: 11, vertical: 10 }),
    background(filled ? Gallery.fill : Gallery.surface),
    strokeBorder({
      color: focused ? Gallery.accent : filled ? "transparent" : Gallery.controlBorder,
      shape: "roundedRectangle",
      cornerRadius: Radius.input,
      style: { lineWidth: 1 },
    }),
    clipShape("roundedRectangle", Radius.input),
  ];
  const input = (
    <TextInput
      value={text}
      placeholder={placeholder ?? (row ? `Add ${label.toLowerCase()}…` : label)}
      editable={editable}
      autoCapitalize={autoCapitalize}
      multiline
      maxLength={maxLength}
      numberOfLines={numberOfLines}
      selectionColor={Gallery.accent}
      placeholderTextColor={Gallery.muted}
      textStyle={{ color: Gallery.ink }}
      modifiers={[
        font({ textStyle: "body" }),
        accessibilityLabel(label),
        ...(row
          ? [frame({ maxWidth: Infinity, minHeight: 44, alignment: "leading" })]
          : hasRow
            ? [frame({ maxWidth: Infinity, alignment: "topLeading" })]
            : boxModifiers),
      ]}
      onFocus={() => {
        setFocused(true);
        onFocus?.();
      }}
      onBlur={() => {
        setFocused(false);
        const latest = limitTextLength(text.get(), maxLength);
        // SwiftUI can keep a keystroke whose change event never reached JavaScript; leaving the field hands it over.
        if (onBlur || latest !== defaultValue) onChangeText(latest);
        onBlur?.();
      }}
      onChangeText={(value) => onChangeText(limitTextLength(value, maxLength))}
    />
  );
  if (row) {
    return (
      <View style={[styles.row, !last && styles.separator, style]}>
        <ThemedText variant="metadata" style={{ color: focused ? Gallery.accent : Gallery.muted }}>
          {label}
        </ThemedText>
        <Host matchContents={{ vertical: true }} colorScheme="light" style={styles.host}>
          {input}
        </Host>
      </View>
    );
  }
  return (
    <Host matchContents={{ vertical: true }} colorScheme="light" style={[styles.host, style]}>
      {hasRow ? (
        <Row alignment="start" spacing={Spacing.compact} modifiers={boxModifiers}>
          {icon && (
            <Icon
              name={icon}
              size={19}
              color={Gallery.muted}
              modifiers={[padding({ top: 2 }), accessibilityHidden(true)]}
            />
          )}
          {input}
        </Row>
      ) : (
        input
      )}
    </Host>
  );
}

const styles = StyleSheet.create({
  host: { width: "100%" },
  row: { paddingTop: Spacing.two },
  separator: { borderBottomColor: Gallery.separator, borderBottomWidth: StyleSheet.hairlineWidth },
});
