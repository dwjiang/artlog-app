import { router } from "expo-router";
import { View } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { EmptyState, EmptySymbol } from "@/components/empty-state";
import { EmptyFrames } from "@/components/empty-state-art";
import { Spacing } from "@/constants/theme";

export function CollectionEmptyState({ kind }: { kind: "artworks" | "visits" }) {
  if (kind === "visits") {
    return (
      <View style={{ paddingTop: Spacing.six, paddingHorizontal: Spacing.five }}>
        <EmptyState
          inset={false}
          compactTitle
          visual={<EmptySymbol name="calendar" size={80} tone="accent" />}
          title="No visits yet."
          detail="Add a museum visit to record its date, artworks, and notes."
          footnote="Your visits stay private until you share them."
        >
          <GalleryButton
            label="Add Visit"
            icon="plus"
            variant="filled"
            fullWidth
            onPress={() => router.push("/visit-add")}
          />
        </EmptyState>
      </View>
    );
  }
  return (
    <EmptyState
      visual={<EmptyFrames />}
      title="No saved artworks yet."
      detail="Scan an artwork to add it to your collection."
    >
      <GalleryButton label="Scan artwork" variant="filled" fullWidth onPress={() => router.navigate("/scan")} />
    </EmptyState>
  );
}
