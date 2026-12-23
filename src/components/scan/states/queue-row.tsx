import { Host, Icon } from "@expo/ui";
import { Button, Menu } from "@expo/ui/swift-ui";
import { accessibilityLabel, buttonStyle, contentShape, disabled, frame, shapes } from "@expo/ui/swift-ui/modifiers";
import { Image } from "expo-image";
import { Link, type LinkMenuActionProps } from "expo-router";
import { StyleSheet, View } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { LoadingRing } from "@/components/loading-ring";
import { MotionPressable } from "@/components/motion-pressable";
import { ThemedText } from "@/components/themed-text";
import { Colors, Gallery, Radius, Spacing } from "@/constants/theme";
import type { RecentScan } from "@/db/repos/pending-scans";
import type { PendingScanStatus } from "@/db/schema";
import { readPhotoSession } from "@/lib/capture/photo-draft";
import { captureFileUri, scanDisplayPath } from "@/lib/files/photos";
import { formatRelativeTime } from "@/lib/queue/relative-time";
import { useRecentScanMetadata } from "@/lib/queue/use-recent-scan-metadata";

export const RETRY_ROW = "Retry Scan";

/** Where a row leads: the scan's local result. */
export const queueResultHref = (item: Pick<RecentScan, "localId">) =>
  ({ pathname: "/result/[scanId]", params: { scanId: `local-${item.localId}` } }) as const;

type RowAction = {
  label: string;
  icon: NonNullable<LinkMenuActionProps["icon"]>;
  destructive?: boolean;
  run: () => void;
};

export function queueStatusText(status: PendingScanStatus): string {
  switch (status) {
    case "queued":
      return "Waiting for signal";
    case "identifying":
      return "Identifying artwork…";
    case "failed":
      return "Identification failed";
    case "identified":
      return "Ready to save";
  }
}

export type QueueRowProps = {
  item: RecentScan;
  now?: number;
  onOpen: (item: RecentScan) => void;
  onRetry: (item: RecentScan) => void;
  retrying?: boolean;
  onDiscard: (item: RecentScan) => void;
  discarding?: boolean;
};

export function QueueRow({
  item,
  now,
  onOpen,
  onRetry,
  onDiscard,
  retrying = false,
  discarding = false,
}: QueueRowProps) {
  const when = formatRelativeTime(item.capturedAt, now);
  const status = queueStatusText(item.status);
  const hasLabel = Boolean(item.labelPhotoPath || item.qrUrl);
  const session = readPhotoSession(item.owner, item.photoPath);
  const { title, attribution, uncertain } = useRecentScanMetadata(item, session);
  const headline = title || (item.status === "identified" ? "Artwork scan" : status);
  const photoCount = session.photos.length + 1;
  const busy = discarding || retrying;
  const actions: RowAction[] = [
    { label: "Resume", icon: "arrow.right", run: () => onOpen(item) },
    ...(item.status === "failed"
      ? [{ label: RETRY_ROW, icon: "arrow.clockwise", run: () => onRetry(item) } satisfies RowAction]
      : []),
    { label: "Discard Scan", icon: "trash", destructive: true, run: () => onDiscard(item) },
  ];
  const menuAction = (action: RowAction) => (
    <Link.MenuAction
      key={action.label}
      icon={action.icon}
      destructive={action.destructive}
      disabled={busy}
      onPress={action.run}
    >
      {action.label}
    </Link.MenuAction>
  );
  return (
    <View style={styles.row}>
      <View style={styles.entry}>
        {/* Link lends the row only its long-press menu. Its trigger is a plain view, so a press reaches the row, which
          closes this sheet before opening the scan. */}
        <Link href={queueResultHref(item)} asChild>
          <Link.Trigger>
            <View collapsable={false} style={styles.trigger}>
              <MotionPressable
                accessibilityRole="button"
                accessibilityLabel={[
                  title || "Artwork scan",
                  attribution,
                  `Scan from ${when}`,
                  status,
                  uncertain && "Possible match",
                ]
                  .filter(Boolean)
                  .join(", ")}
                onPress={() => onOpen(item)}
                disabled={discarding}
                accessibilityState={{ disabled: discarding, busy: discarding }}
                style={styles.capture}
              >
                <Image
                  cachePolicy="memory"
                  source={captureFileUri(scanDisplayPath(item.cropPath))}
                  contentFit="cover"
                  style={styles.thumbnail}
                />
                <View style={styles.text}>
                  <ThemedText variant="button">{headline}</ThemedText>
                  {!!attribution && (
                    <ThemedText variant="secondary" themeColor="textSecondary">
                      {attribution}
                    </ThemedText>
                  )}
                  <ThemedText variant="metadata" themeColor="textSecondary">
                    {when} · {photoCount} {photoCount === 1 ? "photo" : "photos"}
                  </ThemedText>
                  {uncertain && (
                    <ThemedText variant="metadata" themeColor="warning">
                      Possible match
                    </ThemedText>
                  )}
                  {!!title && item.status !== "identified" && (
                    <ThemedText variant="metadata" themeColor={item.status === "failed" ? "error" : "warning"}>
                      {status}
                    </ThemedText>
                  )}
                </View>
                {(busy || item.status === "identifying") && (
                  <LoadingRing accessibilityLabel={discarding ? "Discarding scan…" : retrying ? "Retrying…" : status} />
                )}
                {hasLabel && (
                  <Image
                    source="sf:tag"
                    accessibilityLabel="Label attached"
                    style={styles.labelIcon}
                    tintColor={Colors.light.textSecondary}
                  />
                )}
              </MotionPressable>
            </View>
          </Link.Trigger>
          <Link.Menu>
            {actions.filter((action) => !action.destructive).map(menuAction)}
            <Link.Menu inline>{actions.filter((action) => action.destructive).map(menuAction)}</Link.Menu>
          </Link.Menu>
        </Link>
        {item.status === "failed" && (
          <View style={styles.retry}>
            <GalleryButton label="Retry" disabled={busy} onPress={() => onRetry(item)} />
          </View>
        )}
      </View>
      <Host matchContents colorScheme="light">
        <Menu
          label={
            <Icon
              name="ellipsis"
              size={20}
              color={Gallery.muted}
              modifiers={[frame({ width: 44, height: 44 }), contentShape(shapes.rectangle())]}
            />
          }
          modifiers={[accessibilityLabel(`Options for scan from ${when}`), buttonStyle("plain"), disabled(busy)]}
        >
          {actions.map((action) => (
            <Button
              key={action.label}
              label={action.label}
              systemImage={action.icon}
              role={action.destructive ? "destructive" : undefined}
              modifiers={[disabled(busy)]}
              onPress={action.run}
            />
          ))}
        </Menu>
      </Host>
    </View>
  );
}

const THUMBNAIL_WIDTH = 56;
const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: Spacing.compact,
  },
  entry: { flex: 1 },
  // The long-press preview lifts this view, so it carries the sheet's background.
  trigger: { backgroundColor: Gallery.surface },
  capture: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.compact,
  },
  thumbnail: {
    width: THUMBNAIL_WIDTH,
    height: 52,
    borderRadius: Radius.thumbnail,
    backgroundColor: Gallery.fill,
  },
  text: { flex: 1, gap: Spacing.half },
  retry: { marginLeft: THUMBNAIL_WIDTH + Spacing.compact },
  labelIcon: { width: 20, height: 20 },
});
