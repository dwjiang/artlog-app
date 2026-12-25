import { Image } from "expo-image";
import { StyleSheet, View } from "react-native";

import { SavedWorkImage } from "@/components/collection/saved-work-image";
import { SearchField } from "@/components/search-field";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery } from "@/constants/theme";
import { normalizeSearch } from "@/shared/journal/limits";

const STAGE_ASPECT = 1.04;

export function matchesVisitSearch(work: { title: string; artist: string | null }, query: string) {
  return normalizeSearch(`${work.title} ${work.artist ?? ""}`).includes(normalizeSearch(query));
}

export function VisitGallerySearch({ value, onChangeText }: { value: string; onChangeText: (value: string) => void }) {
  return (
    <SearchField
      label="Search visit artworks"
      variant="grouped"
      placeholder="Search this visit"
      value={value}
      showLabel={false}
      onChange={onChangeText}
      onClear={() => onChangeText("")}
      style={styles.search}
    />
  );
}

export function VisitGalleryArtwork({
  title,
  artist,
  photoCount,
  width,
  path,
  syncing,
}: {
  title: string;
  artist: string | null;
  photoCount: number;
  width: number;
  path: string | null;
  syncing?: string | false | null;
}) {
  return (
    <>
      <View style={styles.stage}>
        <SavedWorkImage
          thumbnail
          path={path}
          syncing={syncing}
          title={title}
          style={{ width, height: width / STAGE_ASPECT }}
        />
        {photoCount !== 1 && (
          <View style={styles.badge}>
            {photoCount > 1 && (
              <Image source="sf:photo.on.rectangle" tintColor={Gallery.muted} style={{ width: 11, height: 11 }} />
            )}
            <Text style={styles.badgeText}>{photoCount ? `${photoCount} photos` : "No photos"}</Text>
          </View>
        )}
      </View>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.artist}>{artist || "Artist unknown"}</Text>
    </>
  );
}

const styles = StyleSheet.create({
  search: {
    marginTop: 5,
    marginBottom: 13,
  },
  stage: {
    aspectRatio: STAGE_ASPECT,
    width: "100%",
    borderRadius: 2,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  badge: {
    position: "absolute",
    bottom: 6,
    right: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    backgroundColor: Gallery.paper,
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 3,
  },
  badgeText: { fontSize: 13, lineHeight: 18, color: Gallery.muted },
  title: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: "600",
    color: Gallery.ink,
    marginTop: 6,
    marginHorizontal: 1,
  },
  artist: {
    fontSize: 13,
    lineHeight: 18,
    color: Gallery.muted,
    marginTop: 2,
    marginHorizontal: 1,
  },
});
