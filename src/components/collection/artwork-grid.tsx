import { Image } from "expo-image";
import { useState, type ReactNode } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";

import { SearchField } from "@/components/search-field";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, Radius, Spacing } from "@/constants/theme";
import type { SavedWork } from "@/db/schema";
import { cropSyncing } from "@/lib/account/photo-sync";
import { gridColumns } from "@/lib/ui/grid-columns";
import { useSafeAreaWidth } from "@/lib/ui/safe-area";

import { SavedWorkImage } from "./saved-work-image";

export const artworkGridGap = 14;

export function useArtworkGrid() {
  const width = useSafeAreaWidth();
  const { fontScale } = useWindowDimensions();
  const columns = gridColumns(2, width, fontScale);
  const tileWidth = (width - Spacing.three * 2 - (columns - 1) * artworkGridGap) / columns;
  return { columns, tileWidth: Math.max(1, tileWidth) };
}

export function ArtworkSearch({
  search,
  onChange,
  placeholder,
  active,
  children,
  disabled,
  maxLength,
}: {
  search: string;
  onChange: (value: string) => void;
  placeholder: string;
  active: boolean;
  children: ReactNode;
  disabled?: boolean;
  maxLength?: number;
}) {
  return (
    <View style={styles.search}>
      <SearchField
        variant="grouped"
        style={{ flex: 1 }}
        label="Search artworks"
        value={search}
        placeholder={placeholder}
        showLabel={false}
        editable={!disabled}
        maxLength={maxLength}
        onChange={onChange}
        onClear={() => onChange("")}
      />
      <View style={[styles.action, active && { backgroundColor: Gallery.accent }]}>
        {children}
        {active && (
          <Image
            source="sf:checkmark.circle.fill"
            tintColor={Gallery.accent}
            accessible={false}
            pointerEvents="none"
            style={styles.check}
          />
        )}
      </View>
    </View>
  );
}

export function artworkCount(count: number) {
  return `${count} ${count === 1 ? "artwork" : "artworks"}`;
}

export function ArtworkTotal({ count }: { count: number }) {
  return count > 0 ? (
    <Text variant="metadata" themeColor="textSecondary" style={styles.total}>
      {artworkCount(count)}
    </Text>
  ) : null;
}

// Tall photos stop at this height-to-width ratio so one portrait doesn't stretch its row.
const MAX_TILE_RATIO = 1.18;

export function useArtworkPhoto(path: string | null, width: number) {
  const [photo, setPhoto] = useState<{ path: string; aspect: number }>();
  const aspect = path && photo?.path === path ? photo.aspect : 1;
  const height = Math.min(width / aspect, width * MAX_TILE_RATIO);
  function onLoad(size: { width: number; height: number }) {
    if (path) setPhoto({ path, aspect: size.width / size.height });
  }
  return { aspect, style: { width: height * aspect, height }, onLoad };
}

export function ArtworkGridContent({
  work,
  photo,
  status,
  children,
}: {
  work: Pick<SavedWork, "title" | "artist" | "cropPath" | "cropStorageId">;
  photo: ReturnType<typeof useArtworkPhoto>;
  status?: string;
  children?: ReactNode;
}) {
  return (
    <>
      <View style={photo.style}>
        <SavedWorkImage
          contain
          path={work.cropPath}
          syncing={cropSyncing(work)}
          title={work.title}
          style={photo.style}
          onLoad={photo.onLoad}
        />
        {children}
      </View>
      <View style={{ gap: Spacing.half }}>
        <Text variant="secondary" style={{ fontWeight: "600" }}>
          {work.title}
        </Text>
        <Text variant="metadata" themeColor="textSecondary">
          {work.artist || "Artist unknown"}
        </Text>
        {status && (
          <Text variant="metadata" themeColor="textSecondary">
            {status}
          </Text>
        )}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingTop: Spacing.one,
    paddingBottom: Spacing.three,
  },
  action: {
    width: 46,
    height: 46,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: Radius.full,
    backgroundColor: Gallery.surface,
  },
  check: {
    position: "absolute",
    top: -2,
    right: -2,
    width: 18,
    height: 18,
    borderRadius: Radius.full,
    backgroundColor: Gallery.surface,
  },
  total: { textAlign: "center", marginBottom: Spacing.three },
});
