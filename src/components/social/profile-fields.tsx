import { Image } from "expo-image";
import { useEffect, useRef, type ComponentProps } from "react";
import { StyleSheet, TextInput, View } from "react-native";

import { SettingsGroup } from "@/components/settings/settings-group";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, Spacing, Typography } from "@/constants/theme";
import {
  canSubmitUsername,
  isUsernameProblem,
  usernameMessages,
  type UsernameCheck,
} from "@/lib/social/use-username-check";
import { announce } from "@/lib/ui/announce";
import { LIMITS } from "@/shared/journal/limits";

import { useRichTextInput } from "./rich-text-input";

// Typing passes through unfinished names, so a result is spoken only once it holds this long.
const ANNOUNCE_AFTER_MS = 600;

type InputProps = Omit<ComponentProps<typeof TextInput>, "style">;

export function ProfileField({ label, ...input }: InputProps & { label: string }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        keyboardAppearance="light"
        selectionColor={Gallery.accent}
        placeholderTextColor={Gallery.muted}
        returnKeyType={input.multiline ? "default" : "next"}
        {...input}
        style={[styles.input, input.multiline && styles.multiline]}
      />
    </View>
  );
}

export function BioField({
  label,
  value,
  onChangeText,
  editable,
}: {
  label: string;
  value: string;
  onChangeText: (bio: string) => void;
  editable: boolean;
}) {
  const tagging = useRichTextInput({
    text: value,
    onChangeText,
    maxLength: LIMITS.bio,
    editable,
    place: { kind: "profile" },
    docked: true,
  });
  return (
    <>
      <SettingsGroup>
        <ProfileField label={label} accessibilityLabel="Bio" multiline {...tagging.inputProps} />
      </SettingsGroup>
      {tagging.suggestions}
    </>
  );
}

/** Speaks each username's result once, however often the check or a save returns to it. */
function useSpokenUsernameCheck(username: string, check: UsernameCheck, { saving }: { saving: boolean }) {
  const heard = useRef<UsernameCheck>(undefined);
  // The format rule reads the same for every name that breaks it, so typing on doesn't repeat it.
  const subject = check === "invalid" ? undefined : username;
  useEffect(() => {
    heard.current = undefined;
  }, [subject]);
  useEffect(() => {
    if (saving) {
      // Heard after a failed save, "available" would sound like success. A taken name may be the one this save just
      // claimed, so it waits for the save to end.
      if (canSubmitUsername(check)) heard.current = check;
      return;
    }
    if (check === "empty" || check === "checking" || check === heard.current) return;
    const timer = setTimeout(() => {
      heard.current = check;
      announce(usernameMessages[check]);
    }, ANNOUNCE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [username, check, saving]);
}

export function UsernameField({
  value,
  onChangeText,
  check,
  hint,
  ...input
}: Omit<InputProps, "value" | "onChangeText"> & {
  value: string;
  onChangeText: (username: string) => void;
  check: UsernameCheck;
  /** Shown instead of the availability status, which then carries no error or success styling. */
  hint?: string;
}) {
  const problem = hint === undefined && isUsernameProblem(check);
  const available = hint === undefined && check === "available";
  useSpokenUsernameCheck(value, hint === undefined ? check : "empty", { saving: input.editable === false });
  return (
    <View style={styles.field}>
      <View style={styles.status}>
        <Text style={styles.label}>Username</Text>
        {available && <Text style={[styles.statusText, { color: Gallery.success }]}>{usernameMessages.available}</Text>}
      </View>
      <View style={styles.usernameInput}>
        <Text style={styles.at}>@</Text>
        <TextInput
          accessibilityLabel="Username"
          value={value}
          onChangeText={(next) => onChangeText(next.toLowerCase().replaceAll(/\s+/g, ""))}
          placeholderTextColor={Gallery.muted}
          maxLength={LIMITS.usernameMax}
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="none"
          autoComplete="off"
          keyboardAppearance="light"
          selectionColor={Gallery.accent}
          returnKeyType="next"
          {...input}
          style={[styles.input, styles.usernameText]}
        />
        {available && <Image source="sf:checkmark" tintColor={Gallery.success} style={styles.statusIcon} />}
      </View>
      {!available && (
        <Text style={[styles.statusText, problem && { color: Gallery.destructive }]}>
          {hint ?? usernameMessages[check]}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { paddingTop: Spacing.compact, paddingBottom: Spacing.two },
  label: { ...Typography.metadata, fontWeight: "500", color: Gallery.muted },
  input: { minHeight: 44, paddingVertical: Spacing.two, paddingHorizontal: 0, color: Gallery.ink, fontSize: 17 },
  multiline: { minHeight: 88, textAlignVertical: "top" },
  usernameInput: { flexDirection: "row", alignItems: "center" },
  at: { fontSize: 17, color: Gallery.ink },
  usernameText: { flex: 1, paddingRight: Spacing.two },
  status: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: Spacing.one,
  },
  statusIcon: { width: 18, height: 18 },
  statusText: { flexShrink: 1, fontSize: 13, lineHeight: 18, color: Gallery.muted },
});
