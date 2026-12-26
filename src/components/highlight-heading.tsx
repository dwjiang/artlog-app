import { StyleSheet, View } from "react-native";

import { Gallery, Spacing } from "@/constants/theme";

import { ThemedText } from "./themed-text";

export function HighlightHeading({ children }: { children: string }) {
  return (
    <View style={styles.highlight}>
      <ThemedText variant="section" accessibilityRole="header" style={styles.text}>
        {children}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  highlight: {
    alignSelf: "flex-start",
    backgroundColor: Gallery.highlight,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.half,
  },
  text: { fontSize: 18, lineHeight: 24 },
});
