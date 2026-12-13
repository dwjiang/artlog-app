import { Link, router } from "expo-router";
import { useRef, type ReactElement, type Ref } from "react";
import { type FlatList, StyleSheet, View, useWindowDimensions } from "react-native";

import { GalleryIconButton } from "@/components/collection/gallery-icon-button";
import { MotionPressable } from "@/components/motion-pressable";
import { usePaneRoom, type PaneRoom } from "@/components/pane-scroll";
import { SafeAreaFlatList } from "@/components/safe-area-scroll";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery } from "@/constants/theme";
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
import { VisitSymbol, visitStyles } from "./visit-ui";

export function VisitRow({
  visit,
  shared = false,
  isNew = false,
  isOpen = false,
}: {
  visit: VisitSummary;
  shared?: boolean;
  isNew?: boolean;
  isOpen?: boolean;
}) {
  const place = visit.city || visit.regionName || countryName(visit.country) || "Location unavailable";
  const artworks = `${visit.works.length} ${visit.works.length === 1 ? "artwork" : "artworks"}`;
  const when =
    isOpen && visit.startedAt !== null
      ? `Since ${formatVisitStart(visit.startedAt, visit.timeZone)}`
      : formatVisitDate(visit.visitedOn);
  const meta = `${when} · ${place} · ${artworks}${shared ? " · Shared ✓" : ""}`;
  return (
    <View style={styles.row}>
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
          <View style={styles.titleRow}>
            <Text style={styles.name}>{visit.venueName}</Text>
            <View style={styles.spacer} />
            <VisitSymbol name="chevron.right" size={13} color={Gallery.muted} />
          </View>
          <Text style={styles.meta}>{meta}</Text>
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
      renderItem={({ item }) =>
        item.kind === "element" ? (
          item.element
        ) : item.kind === "month" ? (
          <Text accessibilityRole="header" style={[visitStyles.eyebrow, styles.section]}>
            {item.title}
          </Text>
        ) : (
          <VisitRow
            visit={item.visit}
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
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: Gallery.separator,
  },
  visit: { flex: 1, paddingVertical: 16, paddingRight: 20, paddingLeft: 4 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  name: {
    flexShrink: 1,
    fontSize: 17,
    lineHeight: 25,
    fontWeight: "600",
    color: Gallery.ink,
  },
  spacer: { flex: 1 },
  meta: { fontSize: 13, lineHeight: 18, color: Gallery.muted, marginTop: 2 },
  section: {
    color: Gallery.muted,
    paddingTop: 15,
    paddingBottom: 8,
    paddingHorizontal: 20,
  },
});
