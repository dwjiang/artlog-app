import { Image } from "expo-image";
import { StyleSheet, View } from "react-native";

import { AppIcon } from "@/components/app-icon";
import { ThemedText } from "@/components/themed-text";
import { Gallery, Radius, Spacing } from "@/constants/theme";

export type PermissionKind = "camera" | "photos" | "location" | "notifications";
/**
 * Exhibition reminders is the notification ask that Want to see raises, since a saved show's only notifications are
 * its reminders.
 */
export type AskKind = PermissionKind | "exhibitionReminders";

type PermissionCopy = {
  name: string;
  headline: string;
  use: { symbol: string; text: string };
  limit: string;
};

export const PERMISSION_COPY: Record<AskKind, PermissionCopy> = {
  camera: {
    name: "Camera",
    headline: "Scan artworks.",
    // No on-device promise: saved photos can reach the Wall, shared visits, and account backups.
    use: { symbol: "camera.viewfinder", text: "Identifies paintings and reads their wall labels." },
    limit: "Only used while Artlog is open.",
  },
  photos: {
    name: "Photos",
    headline: "Keep the photo.",
    use: { symbol: "photo", text: "Adds the full-size original of each artwork you save." },
    limit: "Artlog can’t see your other photos.",
  },
  location: {
    name: "Location",
    headline: "Find the museum.",
    use: { symbol: "building.columns", text: "Names the museum you’re in and groups each visit." },
    limit: "Only used while Artlog is open.",
  },
  notifications: {
    name: "Notification",
    headline: "Hear back from friends.",
    use: {
      symbol: "bell",
      text: "Tells you about friend requests, likes, comments, open visits, and shows you want to see.",
    },
    limit: "Choose which in Settings.",
  },
  exhibitionReminders: {
    name: "Notification",
    headline: "Get show reminders.",
    use: { symbol: "calendar", text: "Reminds you when a saved show opens and a week before it closes." },
    limit: "Choose which in Settings.",
  },
};

type NotificationAskKind = "notifications" | "exhibitionReminders";

/** A permission page's copy with Artlog's icon linked to the permission's tile, for asks shown without a picture. */
export function PermissionAsk({ kind }: { kind: NotificationAskKind }) {
  const { headline, use, limit } = PERMISSION_COPY[kind];
  return (
    <View style={styles.ask}>
      <PermissionMark kind={kind} />
      <ThemedText variant="display" accessibilityRole="header" style={styles.headline}>
        {headline}
      </ThemedText>
      <View style={styles.reasons}>
        <Reason symbol={use.symbol}>{use.text}</Reason>
        <Reason symbol="hand.raised.fill">{limit}</Reason>
      </View>
    </View>
  );
}

/** Artlog's icon linked to the permission's tile, so the page reads as a permission request before any text. */
function PermissionMark({ kind }: { kind: NotificationAskKind }) {
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={`${PERMISSION_COPY[kind].name} permission`}
      style={styles.mark}
    >
      <AppIcon size={TILE} />
      <View style={styles.link}>
        {[0, 1, 2].map((dot) => (
          <View key={dot} style={styles.dot} />
        ))}
      </View>
      <View style={styles.tile}>
        <Image source="sf:bell.fill" tintColor={Gallery.surface} style={styles.symbol} />
      </View>
    </View>
  );
}

function Reason({ symbol, children }: { symbol: string; children: string }) {
  return (
    <View style={styles.reason}>
      <Image source={`sf:${symbol}`} tintColor={Gallery.accent} accessible={false} style={styles.reasonSymbol} />
      <ThemedText themeColor="textSecondary" style={styles.reasonText}>
        {children}
      </ThemedText>
    </View>
  );
}

const TILE = 52;

const styles = StyleSheet.create({
  ask: { gap: Spacing.three },
  headline: { textAlign: "center" },
  mark: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: Spacing.compact },
  // App-icon corners, so the tile reads as a Settings icon beside Artlog's.
  tile: {
    width: TILE,
    height: TILE,
    borderRadius: Radius.card,
    borderCurve: "continuous",
    backgroundColor: Gallery.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  symbol: { width: 28, height: 28 },
  link: { flexDirection: "row", gap: Spacing.one },
  dot: { width: 4, height: 4, borderRadius: 2, backgroundColor: Gallery.controlBorder },
  reasons: {
    gap: Spacing.compact,
    padding: Spacing.three,
    borderRadius: Radius.panel,
    backgroundColor: Gallery.surface,
  },
  reason: { flexDirection: "row", gap: Spacing.compact, alignItems: "flex-start" },
  reasonSymbol: { width: 20, height: 20, marginTop: 2 },
  reasonText: { flex: 1 },
});
