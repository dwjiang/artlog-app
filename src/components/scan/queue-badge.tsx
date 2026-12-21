import { Image } from "expo-image";
import { useRouter } from "expo-router";
import { Pressable, StyleSheet } from "react-native";

import { GlassSurface } from "@/components/glass-surface";
import { ThemedText } from "@/components/themed-text";
import { Colors, Spacing } from "@/constants/theme";
import { useQueue } from "@/lib/queue/use-queue";

export function queueBadgeLabel(total: number): string {
  return `Recent Scans, ${total} ${total === 1 ? "scan" : "scans"}`;
}

/** Includes viewed results until they are saved or discarded. */
export function QueueBadge({ light = false }: { light?: boolean }) {
  const foreground = light ? "text" : "overlayText";
  const router = useRouter();
  const { items } = useQueue();
  if (items.length === 0) return null;
  return (
    <GlassSurface isInteractive tone={light ? "light" : "dark"} style={styles.badge}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={queueBadgeLabel(items.length)}
        onPress={() => router.push("/queue")}
        style={({ pressed }) => [styles.content, pressed && styles.pressed]}
      >
        <Image source="sf:clock.arrow.circlepath" style={styles.icon} tintColor={Colors.light[foreground]} />
        <ThemedText type="smallBold" themeColor={foreground}>
          Recent {items.length}
        </ThemedText>
      </Pressable>
    </GlassSurface>
  );
}

const styles = StyleSheet.create({
  // Stays at the trailing edge when the venue pill steps aside for the visit band.
  badge: { marginLeft: "auto", borderRadius: Spacing.four, overflow: "hidden" },
  content: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.two,
    paddingVertical: Spacing.two + Spacing.half,
    paddingHorizontal: Spacing.three,
  },
  pressed: { opacity: 0.7 },
  icon: { width: 18, height: 18 },
});
