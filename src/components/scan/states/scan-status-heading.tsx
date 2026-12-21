import { Image } from "expo-image";
import { StyleSheet, View } from "react-native";

import { LoadingRing } from "@/components/loading-ring";
import { ThemedText } from "@/components/themed-text";
import { Gallery, Radius, Spacing } from "@/constants/theme";

export function ScanStatusHeading({ status, title }: { status: "queued" | "identifying" | "failed"; title: string }) {
  const failed = status === "failed";
  return (
    <View style={styles.header}>
      <View style={[styles.symbol, failed && styles.warning]}>
        {status === "identifying" ? (
          <LoadingRing accessibilityLabel={title} color={Gallery.accent} />
        ) : (
          <Image
            accessible={false}
            source={failed ? "sf:arrow.clockwise" : "sf:wifi.slash"}
            tintColor={failed ? Gallery.warning : Gallery.accent}
            style={styles.icon}
          />
        )}
      </View>
      <ThemedText accessibilityRole="header" variant="section" style={styles.title}>
        {title}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: Spacing.compact },
  symbol: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: Radius.full,
    backgroundColor: Gallery.highlight,
  },
  warning: { backgroundColor: Gallery.pastels.peach.ground },
  icon: { width: 19, height: 19 },
  title: { flex: 1 },
});
