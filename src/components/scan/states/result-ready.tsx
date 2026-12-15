import { View } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { ThemedText } from "@/components/themed-text";
import { Spacing } from "@/constants/theme";
import { confirmDiscardEdits } from "@/hooks/use-discard-edits-guard";

export function ResultReady({ edited, saving, onOpen }: { edited: boolean; saving: boolean; onOpen: () => void }) {
  function open() {
    if (edited) {
      confirmDiscardEdits(onOpen, "Save your entry first to keep these details, or discard them to view the result.");
    } else {
      onOpen();
    }
  }
  return (
    <View style={{ gap: Spacing.two }}>
      <ThemedText type="subtitle">Your result is ready</ThemedText>
      <GalleryButton label="View result" variant="filled" fullWidth disabled={saving} onPress={open} />
    </View>
  );
}
