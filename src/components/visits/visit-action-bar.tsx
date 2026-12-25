import { useIsFocused } from "expo-router/react-navigation";
import { useEffect, useState } from "react";
import { Keyboard, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ActionStack } from "@/components/action-stack";
import { GalleryButton } from "@/components/collection/gallery-button";
import { Gallery, PanelLayout, PinnedFooterBorder, Spacing } from "@/constants/theme";
import { useLiftToasts } from "@/lib/ui/toast";

/** The open visit's Save & end visit, with Discard beneath; it steps aside while the keyboard covers it. */
export function VisitActionBar({
  saving,
  disabled,
  onSave,
  onDiscard,
}: {
  saving: boolean;
  disabled: boolean;
  onSave: () => void;
  onDiscard: () => void;
}) {
  const { bottom, left, right } = useSafeAreaInsets();
  const [keyboardVisible, setKeyboardVisible] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const show = Keyboard.addListener("keyboardWillShow", () => setKeyboardVisible(true));
    const hide = Keyboard.addListener("keyboardDidHide", () => setKeyboardVisible(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  const [height, setHeight] = useState<number>();
  useLiftToasts(height, useIsFocused() && !keyboardVisible);
  if (keyboardVisible) return null;
  return (
    <View
      onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
      style={{
        paddingLeft: PanelLayout.paddingHorizontal + left,
        paddingRight: PanelLayout.paddingHorizontal + right,
        paddingTop: Spacing.compact,
        paddingBottom: Math.max(bottom, Spacing.compact),
        backgroundColor: Gallery.groupedBackground,
        ...PinnedFooterBorder,
      }}
    >
      <ActionStack
        textActions={
          <GalleryButton
            label="Discard visit"
            destructive
            fullWidth
            disabled={saving || disabled}
            onPress={onDiscard}
          />
        }
      >
        <GalleryButton
          label="Save & end visit"
          busy={saving}
          busyLabel="Saving…"
          variant="filled"
          fullWidth
          disabled={disabled}
          onPress={onSave}
        />
      </ActionStack>
    </View>
  );
}
