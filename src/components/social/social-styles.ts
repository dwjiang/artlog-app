import { StyleSheet } from "react-native";

import { Gallery, Spacing, Typography } from "@/constants/theme";

export const socialStyles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Gallery.groupedBackground },
  content: { paddingBottom: Spacing.four },
  state: {
    paddingHorizontal: Spacing.content,
    paddingVertical: Spacing.five,
    gap: Spacing.three,
    alignItems: "center",
    width: "100%",
  },
  body: {
    ...Typography.secondary,
    color: Gallery.muted,
    textAlign: "center",
    maxWidth: 420,
  },
  caption: { ...Typography.metadata, color: Gallery.muted },
  footer: {
    paddingHorizontal: Spacing.content,
    paddingVertical: Spacing.four,
    gap: Spacing.two,
    alignItems: "center",
  },
});
