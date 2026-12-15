import { useRef, useState } from "react";
import { Linking, View } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { ThemedText } from "@/components/themed-text";
import { Spacing } from "@/constants/theme";
import { APP_STORE_URL } from "@/lib/app-update";
import { reportError } from "@/lib/observability";

export function AppUpdateButton({ label = "Update Artlog" }: { label?: string }) {
  // The ref stops a second tap before React commits "opening".
  const opening = useRef(false);
  const [status, setStatus] = useState<"idle" | "opening" | "failed">("idle");

  const openStore = async () => {
    if (opening.current) return;
    opening.current = true;
    setStatus("opening");
    let next: "idle" | "failed" = "idle";
    try {
      await Linking.openURL(APP_STORE_URL);
    } catch (cause) {
      reportError(cause, "app-update.open-store", { level: "warning" });
      next = "failed";
    }
    opening.current = false;
    setStatus(next);
  };

  return (
    <View style={{ gap: Spacing.two }}>
      <GalleryButton
        label={label}
        icon="arrow.up.right"
        iconPosition="trailing"
        variant="filled"
        fullWidth
        busy={status === "opening"}
        busyLabel="Opening the App Store"
        onPress={() => void openStore()}
      />
      {status === "failed" && (
        <ThemedText accessibilityRole="alert" themeColor="error" type="small">
          Couldn’t open the App Store. Try again.
        </ThemedText>
      )}
    </View>
  );
}
