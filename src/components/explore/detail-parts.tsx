import { Image } from "expo-image";
import { openBrowserAsync } from "expo-web-browser";
import type { ReactNode } from "react";
import { Linking, StyleSheet, View, useWindowDimensions } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { MotionPressable } from "@/components/motion-pressable";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, GroupedPanel, PanelLayout, Radius, Spacing, Typography } from "@/constants/theme";
import { useToggleBounce } from "@/hooks/use-symbol-bounce";
import type { ExhibitionStatus } from "@/lib/explore/exhibition-timing";
import type { ExploreMuseum } from "@/lib/explore/types";
import { reportError } from "@/lib/observability";
import { useSafeAreaWidth } from "@/lib/ui/safe-area";

import { HeaderPhoto } from "./explore-image";
import { LocationMap } from "./location-map";

export function DetailPhoto({
  image,
  fallbackAspect,
  credit,
  hint,
  role = "link",
  onPress,
}: {
  image: { uri: string; label: string };
  fallbackAspect: number;
  credit: string;
  hint: string;
  role?: "link" | "button";
  onPress: () => void;
}) {
  const width = useSafeAreaWidth() - 2 * (PanelLayout.paddingHorizontal + Spacing.two);
  return (
    <MotionPressable
      accessibilityRole={role}
      accessibilityLabel={credit}
      accessibilityHint={hint}
      onPress={onPress}
      style={styles.photo}
    >
      <HeaderPhoto uri={image.uri} label={image.label} width={width} fallbackAspect={fallbackAspect} />
      <Text variant="metadata" style={styles.credit}>
        {credit}
      </Text>
    </MotionPressable>
  );
}

function openMaps(query: string, context: string) {
  Linking.openURL(`https://maps.apple.com/?${query}`).catch((error: unknown) =>
    reportError(error, context, { level: "warning" }),
  );
}

export function openDirections(museum: ExploreMuseum) {
  openMaps(`daddr=${museum.lat},${museum.lng}&q=${encodeURIComponent(museum.name)}`, "explore.directions");
}

/**
 * A detail page's map of `museum`. It takes no gestures, so a drag that starts on it scrolls the page; a tap opens the
 * museum in Maps.
 */
export function LocationPreview({ museum, children }: { museum: ExploreMuseum; children?: ReactNode }) {
  return (
    <View style={detailStyles.section}>
      <Text variant="section" accessibilityRole="header">
        Location
      </Text>
      <MotionPressable
        accessibilityRole="button"
        accessibilityLabel={`Map of ${museum.name}`}
        accessibilityHint="Opens in Maps"
        onPress={() =>
          openMaps(`ll=${museum.lat},${museum.lng}&q=${encodeURIComponent(museum.name)}`, "explore.open_map")
        }
      >
        <View pointerEvents="none">
          <LocationMap museum={museum} />
        </View>
      </MotionPressable>
      {children}
    </View>
  );
}

/** Opens a page credited for a show or a photo; `context` names it in error reports. */
export function openSourcePage(url: string, context: string) {
  openBrowserAsync(url).catch((error: unknown) => reportError(error, context, { level: "warning" }));
}

/** A detail page's Want to see toggle beside directions to `museum`, side by side while both fit. */
export function DetailActions({
  saved,
  ready,
  onToggle,
  museum,
}: {
  saved: boolean;
  ready: boolean;
  onToggle: () => void;
  museum: ExploreMuseum | undefined;
}) {
  const bounce = useToggleBounce(ready ? saved : undefined);
  const { fontScale } = useWindowDimensions();
  const action = { flexGrow: 1, flexShrink: 1, flexBasis: 144 * fontScale };
  return (
    <View style={styles.actions}>
      <View style={action}>
        <GalleryButton
          // The list's own name in both states, so it never reads as a collection save; the checkmark and outline show it's on.
          label="Want to see"
          accessibilityLabel={saved ? "Remove from Want to see" : "Want to see"}
          icon={saved ? "checkmark" : "bookmark"}
          iconModifiers={bounce}
          variant={saved ? "outlined" : "filled"}
          fullWidth
          size="compact"
          minHeight={48}
          disabled={!ready}
          onPress={onToggle}
        />
      </View>
      {museum && (
        <View style={action}>
          <GalleryButton
            label="Directions"
            icon="arrow.triangle.turn.up.right.diamond"
            variant="filled"
            size="compact"
            tone="neutral"
            fullWidth
            onPress={() => openDirections(museum)}
          />
        </View>
      )}
    </View>
  );
}

const CHIPS = {
  warning: { icon: "sf:hourglass", color: Gallery.warning, background: "#F8EFDF" },
  accent: { icon: "sf:calendar", color: Gallery.accent, background: Gallery.highlight },
  muted: { icon: "sf:calendar", color: Gallery.ink, background: Gallery.fill },
} as const;

export function StatusChip({ status }: { status: ExhibitionStatus }) {
  const { fontScale } = useWindowDimensions();
  const chip = CHIPS[status.tone];
  return (
    <View style={[styles.chip, { backgroundColor: chip.background }]}>
      <Image
        source={chip.icon}
        tintColor={chip.color}
        accessible={false}
        style={{ width: 12 * fontScale, height: 12 * fontScale }}
      />
      <Text style={[styles.chipLabel, { color: chip.color }]}>{status.label}</Text>
    </View>
  );
}

/** One fact about a visit, such as the dates, behind its symbol. With `onPress` it is a link. */
export function FactRow({
  icon,
  children,
  last = false,
  onPress,
}: {
  icon: string;
  children: string;
  last?: boolean;
  onPress?: () => void;
}) {
  const { fontScale } = useWindowDimensions();
  const style = [styles.fact, !last && styles.separator];
  const content = (
    <>
      <Image
        source={`sf:${icon}`}
        tintColor={onPress ? Gallery.accent : Gallery.ink}
        accessible={false}
        style={{ width: 20 * fontScale, height: 20 * fontScale }}
      />
      <Text style={[styles.factText, onPress && styles.link]}>{children}</Text>
      {onPress && (
        <Image source="sf:arrow.up.right" tintColor={Gallery.accent} accessible={false} style={styles.external} />
      )}
    </>
  );
  return onPress ? (
    <MotionPressable accessibilityRole="link" onPress={onPress} style={style}>
      {content}
    </MotionPressable>
  ) : (
    <View style={style}>{content}</View>
  );
}

export const detailStyles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Gallery.groupedBackground },
  content: { ...PanelLayout, paddingTop: Spacing.two, paddingBottom: Spacing.five },
  details: { ...GroupedPanel, gap: Spacing.three, paddingVertical: Spacing.content },
  section: { ...GroupedPanel, gap: Spacing.compact },
});

const styles = StyleSheet.create({
  photo: { alignItems: "center", gap: Spacing.two, marginBottom: Spacing.two },
  credit: { textAlign: "center", color: Gallery.ink },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  chip: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Radius.full,
  },
  chipLabel: { fontSize: 13, lineHeight: 18, fontWeight: "600", flexShrink: 1 },
  fact: { flexDirection: "row", alignItems: "center", gap: Spacing.compact, paddingVertical: Spacing.compact },
  separator: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Gallery.separator },
  factText: { ...Typography.body, color: Gallery.ink, flex: 1 },
  link: { color: Gallery.accent },
  external: { width: 16, height: 16 },
});
