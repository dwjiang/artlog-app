import { StyleSheet } from "react-native";

import { GlassSurface } from "@/components/glass-surface";
import { ThemedText } from "@/components/themed-text";
import { Spacing } from "@/constants/theme";
import { useAnnouncement } from "@/lib/ui/announce";

/** A caption legible over any scene: bold white text on a scrim capsule. It is announced unless `quiet`. */
export function OverlayCaption({
  children,
  hint,
  quiet = false,
}: {
  children: string;
  hint?: string;
  quiet?: boolean;
}) {
  useAnnouncement(quiet ? undefined : children);
  useAnnouncement(quiet ? undefined : hint);
  return (
    <GlassSurface style={styles.caption}>
      <ThemedText type="smallBold" themeColor="overlayText" style={styles.captionText}>
        {children}
      </ThemedText>
      {hint && (
        <ThemedText type="small" themeColor="overlayText" style={styles.captionText}>
          {hint}
        </ThemedText>
      )}
    </GlassSurface>
  );
}

const styles = StyleSheet.create({
  caption: {
    alignSelf: "center",
    alignItems: "center",
    gap: Spacing.half,
    maxWidth: "90%",
    minHeight: 44,
    justifyContent: "center",
    borderRadius: Spacing.four,
    overflow: "hidden",
    paddingVertical: Spacing.two + Spacing.half,
    paddingHorizontal: Spacing.three,
  },
  captionText: { textAlign: "center" },
});
