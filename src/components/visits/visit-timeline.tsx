import { Link, router } from "expo-router";
import { useRef, type ReactElement, type Ref } from "react";
import { type FlatList, StyleSheet, View, useWindowDimensions } from "react-native";

import { GalleryIconButton } from "@/components/collection/gallery-icon-button";
import { MotionPressable } from "@/components/motion-pressable";
import { usePaneRoom, type PaneRoom } from "@/components/pane-scroll";
import { SafeAreaFlatList } from "@/components/safe-area-scroll";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, Radius, Spacing, Typography } from "@/constants/theme";
import { useLocalOwner } from "@/lib/account/owner-store";
import {
  countryName,
  formatVisitDate,
  formatVisitStart,
  groupHistoryByMonth,
  placeIdentity,
} from "@/lib/journal/history";
import { isVisitNew, useSeenVisits } from "@/lib/journal/visit-seen";
import type { VisitSummary } from "@/lib/journal/visit-summaries";
import { useSocialQuery } from "@/lib/social/use-social-query";
import { useSocialSession } from "@/lib/social/use-social-session";
import { useVenue } from "@/lib/venue/use-venue";

import { api } from "../../../convex/_generated/api";
import { VisitSymbol } from "./visit-ui";

export function VisitRow({
  visit,
  shared = false,
  isNew = false,
  isOpen = false,
  showYear = true,
  divider = false,
}: {
  visit: VisitSummary;
  shared?: boolean;
  isNew?: boolean;
  isOpen?: boolean;
  showYear?: boolean;
  divider?: boolean;
}) {
  const place = visit.city || visit.regionName || countryName(visit.country) || "Location unavailable";
  const artworks = `${visit.works.length} ${visit.works.length === 1 ? "artwork" : "artworks"}`;
  const when =
    isOpen && visit.startedAt !== null
      ? `Since ${formatVisitStart(visit.startedAt, visit.timeZone)}`
      : formatVisitDate(visit.visitedOn, { year: showYear });
  const meta = `${when} · ${place} · ${artworks}${shared ? " · Shared ✓" : ""}`;
  return (
    <View style={[styles.row, divider && styles.divider]}>
      <View style={styles.museum}>
        <GalleryIconButton
          label={`View visits to ${visit.venueName}`}
          icon="building.columns"
          tone="accent"
          onPress={() =>
            router.push({
              pathname: "/visit-place",
              params: { placeKey: placeIdentity(visit).key, name: visit.venueName, venueId: visit.venueId },
            })
          }
        />
      </View>
      <Link
        href={{
          pathname: "/journal/[visitId]",
          params: { visitId: visit.localId },
        }}
        asChild
      >
        <MotionPressable
          accessibilityRole="button"
          accessibilityLabel={`${visit.venueName}, ${formatVisitDate(visit.visitedOn)}, ${artworks}${isOpen ? ", visiting now" : isNew ? ", new" : ""}`}
          style={styles.visit}
        >
          <View style={styles.copy}>
            <Text style={styles.name}>{visit.venueName}</Text>
            <Text style={styles.meta}>{meta}</Text>
          </View>
          <VisitSymbol name="chevron.right" size={13} color={Gallery.muted} />
        </MotionPressable>
      </Link>
    </View>
  );
}
export function VisitTimeline({
  visits,
  header,
  controls,
  footer,
  groupByMuseum = false,
  paneRef,
  empty = false,
}: {
  visits: VisitSummary[];
  header?: ReactElement;
  controls?: ReactElement;
  footer?: ReactElement;
  groupByMuseum?: boolean;
  paneRef?: Ref<PaneRoom>;
  /** The footer shows only an empty state. */
  empty?: boolean;
}) {
  const { fontScale } = useWindowDimensions();
  const list = useRef<FlatList<Row>>(null);
  const room = usePaneRoom(list, { handle: paneRef, empty });
  const session = useSocialSession();
  const sharing = useSocialQuery(api.sharedVisits.listShared, session.status === "ready" ? {} : "skip", session.key);
  const shared = new Set(sharing.data);
  const seen = useSeenVisits(useLocalOwner());
  const open = useVenue().visit?.localId;
  const sections = groupByMuseum
    ? [...new Set(visits.map((visit) => visit.venueId))].map((id) => {
        const data = visits.filter((visit) => visit.venueId === id);
        return { key: id, title: data[0].venueName, data };
      })
    : groupHistoryByMonth(visits);
  type Row =
    | { key: string; kind: "element"; element: ReactElement }
    | { key: string; kind: "month"; title: string }
    | { key: string; kind: "visit"; visit: VisitSummary };
  const rows: Row[] = [];
  if (controls) {
    rows.push({ key: "controls", kind: "element", element: controls });
  }
  for (const section of sections) {
    rows.push({
      key: `month:${section.key}`,
      kind: "month",
      title: section.title,
    });
    for (const visit of section.data) {
      rows.push({ key: visit.localId, kind: "visit", visit });
    }
  }
  return (
    <SafeAreaFlatList
      ref={list}
      style={styles.list}
      data={rows}
      keyExtractor={(row) => row.key}
      contentInsetAdjustmentBehavior="automatic"
      bounces={!empty}
      onLayout={room.onLayout}
      onScroll={room.onScroll}
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      ListHeaderComponent={header && <View onLayout={room.onHeaderLayout}>{header}</View>}
      stickyHeaderIndices={controls && fontScale < 1.5 ? [header ? 1 : 0] : undefined}
      contentContainerStyle={{ paddingBottom: empty ? 0 : 30, minHeight: room.minHeight }}
      ListFooterComponent={footer}
      renderItem={({ item, index }) =>
        item.kind === "element" ? (
          item.element
        ) : item.kind === "month" ? (
          <Text accessibilityRole="header" variant="section" style={styles.section}>
            {item.title}
          </Text>
        ) : (
          <VisitRow
            visit={item.visit}
            showYear={groupByMuseum}
            divider={rows[index - 1]?.kind === "visit"}
            shared={shared.has(item.visit.localId)}
            isNew={isVisitNew(item.visit, seen)}
            isOpen={item.visit.localId === open}
          />
        )
      }
    />
  );
}
const styles = StyleSheet.create({
  list: { backgroundColor: Gallery.paper },
  row: {
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: 18,
  },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Gallery.separator },
  museum: { borderRadius: Radius.full, backgroundColor: Gallery.highlight },
  visit: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: Spacing.three,
    paddingLeft: Spacing.compact,
    gap: Spacing.two,
  },
  copy: { flex: 1, gap: Spacing.one },
  name: Typography.button,
  meta: { fontSize: 13, lineHeight: 18, color: Gallery.muted },
  section: { paddingTop: 18, paddingBottom: Spacing.half, paddingHorizontal: 18 },
});
