import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { ListRow, ListSection } from "@/components/list-row";
import { CloseButton } from "@/components/sheet-controls";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, Radius, Spacing } from "@/constants/theme";
import { formatVisitDate } from "@/lib/journal/history";
import type { ArtworkSort, LibraryVisit } from "@/lib/wall/artwork-library";

import { artworkCount } from "./artwork-grid";
import { GalleryButton } from "./gallery-button";
import { NativeSegmentedPicker } from "./native-segmented-picker";
import { WallSheet } from "./wall-sheet";

export type ArtworkFilters = { visitId: string; sort: ArtworkSort; notOnWall: boolean };

export const defaultFilters: ArtworkFilters = { visitId: "", sort: "recent", notOnWall: true };

const sortOptions = [
  { value: "recent", label: "Recently Saved" },
  { value: "title", label: "Title" },
  { value: "artist", label: "Artist" },
] as const;

export function artworkFilterSummary(filters: ArtworkFilters, visit?: LibraryVisit) {
  const scope = filters.notOnWall ? "Not on Wall" : "All Artworks";
  const place = visit ? `${visit.venueName} · ${formatVisitDate(visit.visitedOn)}` : "All Visits";
  const sort = sortOptions.find((option) => option.value === filters.sort)!.label;
  return `${scope}, ${place}, Sort by ${sort}`;
}

export function WallArtworkFilters({
  filters,
  visits,
  countMatches,
  onApply,
  onDismiss,
}: {
  filters: ArtworkFilters;
  visits: LibraryVisit[];
  countMatches: (filters: ArtworkFilters) => number;
  onApply: (filters: ArtworkFilters) => void;
  onDismiss: () => void;
}) {
  const [draft, setDraft] = useState(filters);
  return (
    <WallSheet
      title="Filter & Sort"
      grouped
      onDismiss={onDismiss}
      header={
        <View style={styles.header}>
          <View style={styles.side}>
            <GalleryButton label="Reset" fullWidth={false} onPress={() => setDraft(defaultFilters)} />
          </View>
          <Text variant="section" accessibilityRole="header" style={styles.title}>
            Filter &amp; Sort
          </Text>
          <View style={[styles.side, { alignItems: "flex-end" }]}>
            <View style={styles.close}>
              <CloseButton onPress={onDismiss} />
            </View>
          </View>
        </View>
      }
      footer={
        <View style={styles.footer}>
          <GalleryButton
            label={`Show ${artworkCount(countMatches(draft))}`}
            fullWidth
            variant="filled"
            onPress={() => onApply(draft)}
          />
        </View>
      }
    >
      <View style={styles.content}>
        <NativeSegmentedPicker
          grouped
          label="Show artworks"
          value={draft.notOnWall ? "available" : "all"}
          options={[
            { value: "available", label: "Not on Wall" },
            { value: "all", label: "All Artworks" },
          ]}
          onChange={(value) => setDraft({ ...draft, notOnWall: value === "available" })}
        />
        <ListSection title="Visit">
          <ListRow
            title="All Visits"
            first
            last={visits.length === 0}
            accessory="check"
            selected={!draft.visitId}
            onPress={() => setDraft({ ...draft, visitId: "" })}
          />
          {visits.map((visit, index) => {
            const date = formatVisitDate(visit.visitedOn);
            return (
              <ListRow
                key={visit.localId}
                title={visit.venueName}
                subtitle={date}
                accessibilityLabel={`${visit.venueName} · ${date}`}
                accessory="check"
                selected={draft.visitId === visit.localId}
                last={index === visits.length - 1}
                onPress={() => setDraft({ ...draft, visitId: visit.localId })}
              />
            );
          })}
        </ListSection>
        <ListSection title="Sort by">
          {sortOptions.map(({ value, label }, index) => (
            <ListRow
              key={value}
              title={label}
              first={index === 0}
              last={index === sortOptions.length - 1}
              accessory="check"
              selected={draft.sort === value}
              onPress={() => setDraft({ ...draft, sort: value })}
            />
          ))}
        </ListSection>
      </View>
    </WallSheet>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: Spacing.three, paddingTop: Spacing.three, flexDirection: "row", alignItems: "center" },
  side: { flex: 1, alignItems: "flex-start" },
  title: { flexShrink: 1, maxWidth: "55%", textAlign: "center" },
  close: { backgroundColor: Gallery.surface, borderRadius: Radius.full },
  content: { padding: Spacing.three, gap: Spacing.three },
  footer: { paddingHorizontal: Spacing.three, paddingVertical: Spacing.compact },
});
