import type { ReactNode } from "react";
import { FlatList, StyleSheet, View, useWindowDimensions, type FlatListProps } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { ThemedText as Text } from "@/components/themed-text";
import { PanelLayout, Spacing } from "@/constants/theme";
import { useSafeAreaBleed } from "@/lib/ui/safe-area";

const SHELF_GAP = Spacing.compact;

export function ExploreSectionHeading({
  title,
  heading,
  onSeeAll,
}: {
  title: string;
  heading?: ReactNode;
  onSeeAll: () => void;
}) {
  const { fontScale } = useWindowDimensions();
  return (
    <View style={[styles.heading, fontScale > 1.4 && styles.stacked]}>
      <View style={styles.title}>
        {heading ?? (
          <Text variant="section" accessibilityRole="header">
            {title}
          </Text>
        )}
      </View>
      <GalleryButton label="See all" accessibilityLabel={`See all: ${title}`} fullWidth={false} onPress={onSeeAll} />
    </View>
  );
}

// Not a content `gap`: its strips belong to no cell, and a list whose render window ends in one draws every item.
const ShelfGap = () => <View style={styles.gap} />;

/**
 * A sideways row of items `itemWidth` wide that runs under the side bars to the screen edges. Its leading padding is
 * outside the snapping steps, so every stop rests an item's leading edge on the content inset, as App Store shelves do.
 */
export function ExploreShelf<T>({ itemWidth, ...props }: Omit<FlatListProps<T>, "horizontal"> & { itemWidth: number }) {
  const bleed = useSafeAreaBleed(styles.shelf);
  return (
    <FlatList
      horizontal
      showsHorizontalScrollIndicator={false}
      style={bleed.style}
      contentContainerStyle={bleed.contentContainerStyle}
      ItemSeparatorComponent={ShelfGap}
      initialNumToRender={5}
      windowSize={5}
      snapToInterval={itemWidth + SHELF_GAP}
      snapToAlignment="start"
      decelerationRate="fast"
      {...props}
    />
  );
}

const styles = StyleSheet.create({
  heading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: Spacing.two,
    paddingLeft: Spacing.content,
    paddingRight: Spacing.compact,
    minHeight: 44,
  },
  stacked: { flexDirection: "column", alignItems: "flex-start", gap: 0 },
  title: { flexShrink: 1, maxWidth: "100%" },
  shelf: { paddingHorizontal: PanelLayout.paddingHorizontal },
  gap: { width: SHELF_GAP },
});
