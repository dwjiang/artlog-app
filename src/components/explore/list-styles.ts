import { StyleSheet } from "react-native";

import { Gallery, Spacing } from "@/constants/theme";

export const listStyles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Gallery.paper },
  content: { paddingBottom: Spacing.five },
});
