import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@/components/motion-pressable";
import { SafeAreaFlatList } from "@/components/safe-area-scroll";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, Spacing, Typography } from "@/constants/theme";
import { nearbyMuseums } from "@/lib/explore/lists";
import { museumLine, museumSummary } from "@/lib/explore/museum-summary";
import type { ExploreCatalog, ExploreMuseum } from "@/lib/explore/types";
import { useExplore } from "@/lib/explore/use-explore";

import { openMuseum } from "./explore-routes";
import { ExploreState } from "./explore-state";
import { listStyles } from "./list-styles";
import { MuseumPhoto, MuseumSummaryLine } from "./museum-tile";
import { WantToSeeMuseumButton } from "./want-to-see-button";

export function MuseumListScreen() {
  const explore = useExplore();
  const { data } = explore;
  if (!data) return <ExploreState view={explore} subject="museums" />;
  const museums = nearbyMuseums(data);
  return (
    <SafeAreaFlatList
      style={listStyles.root}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={listStyles.content}
      data={museums}
      keyExtractor={(museum) => museum.id}
      windowSize={7}
      renderItem={({ item, index }) => (
        <MuseumRow data={data} museum={item} first={index === 0} last={index === museums.length - 1} />
      )}
    />
  );
}

export function MuseumRow({
  data,
  museum,
  first = false,
  last = false,
  selected = false,
}: {
  data: ExploreCatalog;
  museum: ExploreMuseum;
  first?: boolean;
  last?: boolean;
  selected?: boolean;
}) {
  const summary = museumSummary(data, museum);
  const line = museumLine(museum);
  return (
    <View style={[listStyles.row, first && listStyles.first, last && listStyles.last, selected && styles.selected]}>
      <MotionPressable
        accessibilityRole="button"
        accessibilityState={{ selected }}
        accessibilityLabel={[museum.name, line, summary.count, summary.ending].filter(Boolean).join(", ")}
        onPress={() => openMuseum(museum.id)}
        style={listStyles.rowContent}
      >
        <MuseumPhoto data={data} museum={museum} width={64} height={64} />
        <View style={[styles.text, !last && listStyles.separator]}>
          <Text style={styles.name}>{museum.name}</Text>
          {line !== "" && <Text style={styles.line}>{line}</Text>}
          <MuseumSummaryLine data={data} museum={museum} />
        </View>
      </MotionPressable>
      <View style={[listStyles.accessory, !last && listStyles.separator]}>
        <WantToSeeMuseumButton museum={museum} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  text: { flex: 1, alignSelf: "stretch", justifyContent: "center", gap: 2, paddingVertical: Spacing.compact },
  selected: { backgroundColor: Gallery.highlight },
  name: { ...Typography.button, color: Gallery.ink },
  line: { fontSize: 14, lineHeight: 20, color: Gallery.muted },
});
