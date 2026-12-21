import { StyleSheet } from "react-native";

import { Gallery, GroupedPanel, PanelLayout, PanelCorners, Spacing } from "@/constants/theme";

export const listStyles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Gallery.groupedBackground },
  content: { paddingHorizontal: PanelLayout.paddingHorizontal, paddingTop: Spacing.two, paddingBottom: Spacing.five },
  row: {
    backgroundColor: Gallery.surface,
    flexDirection: "row",
    alignItems: "stretch",
    paddingLeft: GroupedPanel.padding,
    paddingRight: Spacing.two,
  },
  ...PanelCorners,
  rowContent: { flex: 1, flexDirection: "row", alignItems: "center", gap: Spacing.compact },
  separator: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Gallery.separator },
  accessory: { justifyContent: "center" },
});
