import { StyleSheet, View } from "react-native";

import { Gallery, Spacing } from "@/constants/theme";

export function VisitSeparator() {
  return (
    <View style={{ backgroundColor: Gallery.surface, paddingHorizontal: Spacing.content }}>
      <View style={{ backgroundColor: Gallery.separator, height: StyleSheet.hairlineWidth }} />
    </View>
  );
}
