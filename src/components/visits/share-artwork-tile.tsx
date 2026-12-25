import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { SavedWorkImage } from "@/components/collection/saved-work-image";
import { PopInBadge } from "@/components/pop-on-turn-on";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, Radius } from "@/constants/theme";
import { playToggleHaptic } from "@/lib/ui/haptics";

import { VisitSymbol } from "./visit-ui";

export function ShareTileImage({
  size,
  selected,
  badge,
  children,
}: {
  size: number;
  selected: boolean;
  badge: ReactNode;
  children: ReactNode;
}) {
  return (
    <View style={[styles.stage, { width: size, height: size }]}>
      {children}
      <View pointerEvents="none" style={styles.badge} />
      <PopInBadge on={selected} style={[styles.badge, styles.checked]}>
        {badge}
      </PopInBadge>
    </View>
  );
}

/**
 * One square artwork in the share grid. Tapping it includes or leaves it out; an included one shows its place in the
 * shared order and a link that picks which of its photos are shared.
 */
export function ShareArtworkTile({
  title,
  artist,
  path,
  size,
  position,
  photos,
  disabled,
  selectable,
  onToggle,
  onChoosePhotos,
  onMove,
}: {
  title: string;
  artist: string | null;
  path: string | null;
  size: number;
  /** Zero-based place in the shared order, or undefined when the artwork is left out. */
  position?: number;
  photos: { chosen: number; total: number };
  disabled: boolean;
  selectable: boolean;
  onToggle: () => void;
  onChoosePhotos: () => void;
  onMove?: (offset: -1 | 1) => void;
}) {
  const included = position !== undefined;
  return (
    <View style={{ width: size }}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={`Share ${title}`}
        accessibilityValue={included ? { text: `${position + 1}` } : undefined}
        accessibilityState={{ checked: included, disabled: disabled || !selectable }}
        accessibilityActions={
          onMove
            ? [
                { name: "moveEarlier", label: "Move earlier" },
                { name: "moveLater", label: "Move later" },
              ]
            : undefined
        }
        onAccessibilityAction={(event) => onMove?.(event.nativeEvent.actionName === "moveEarlier" ? -1 : 1)}
        disabled={disabled || !selectable}
        onPress={() => {
          playToggleHaptic(!included);
          onToggle();
        }}
      >
        <ShareTileImage
          size={size}
          selected={included}
          badge={<Text style={styles.badgeText}>{included ? position + 1 : ""}</Text>}
        >
          <SavedWorkImage
            thumbnail
            contain={included}
            path={path}
            title={title}
            style={{ width: size, height: size }}
          />
        </ShareTileImage>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.artist}>{artist || "Artist unknown"}</Text>
      </Pressable>
      {included && photos.total > 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Choose photos for ${title}, ${photos.chosen} of ${photos.total} selected`}
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={onChoosePhotos}
          style={styles.photosLink}
        >
          <Text style={styles.photosText}>
            {photos.chosen} of {photos.total} {photos.total === 1 ? "photo" : "photos"}
          </Text>
          <VisitSymbol name="chevron.right" size={9} color={Gallery.accent} />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stage: {
    borderRadius: Radius.thumbnail,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  badge: {
    position: "absolute",
    top: 6,
    right: 6,
    minWidth: 26,
    minHeight: 26,
    paddingHorizontal: 3,
    borderRadius: Radius.full,
    borderWidth: 2,
    borderColor: Gallery.surface,
    backgroundColor: "rgba(27, 37, 49, 0.35)",
    boxShadow: "0 1px 3px rgba(0,0,0,0.14)",
    alignItems: "center",
    justifyContent: "center",
  },
  checked: { backgroundColor: Gallery.accent },
  badgeText: { fontSize: 13, lineHeight: 17, fontWeight: "600", color: Gallery.surface, fontVariant: ["tabular-nums"] },
  title: { fontSize: 15, lineHeight: 21, fontWeight: "600", color: Gallery.ink, marginTop: 8 },
  artist: { fontSize: 13, lineHeight: 18, color: Gallery.muted, marginTop: 2 },
  photosLink: { flexDirection: "row", alignItems: "center", gap: 3, minHeight: 44 },
  photosText: { flexShrink: 1, fontSize: 13, lineHeight: 18, color: Gallery.accent },
});
