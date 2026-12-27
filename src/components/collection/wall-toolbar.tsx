import { StyleSheet, View, useWindowDimensions } from "react-native";

import { Gallery, Radius } from "@/constants/theme";

import { TabActions } from "./collection-tabs";
import { GalleryButton } from "./gallery-button";
import { GalleryIconButton } from "./gallery-icon-button";

/** All Artworks and Edit Wall beside the Wall/Visits switch. */
export function WallToolbar({
  count,
  onEdit,
  onAllArtworks,
  disabled,
  opening = false,
  refreshing,
  saving = false,
}: {
  /** The saved artworks All Artworks opens. */
  count: number;
  /** Leaving this out hides Edit Wall, for a wall that did not load. */
  onEdit?: () => void;
  onAllArtworks: () => void;
  disabled: boolean;
  /** Holds Edit Wall's place until the wall opens. */
  opening?: boolean;
  refreshing: boolean;
  /** Another screen is saving the wall, which holds Edit Wall but leaves All Artworks open. */
  saving?: boolean;
}) {
  const stacked = useWindowDimensions().fontScale >= 1.5;
  const label = `All Artworks, ${count} ${count === 1 ? "artwork" : "artworks"}`;
  const allArtworks = { icon: "square.grid.2x2", disabled, onPress: onAllArtworks } as const;
  return (
    <TabActions>
      {stacked ? (
        <GalleryButton
          {...allArtworks}
          label="All Artworks"
          accessibilityLabel={label}
          variant="filled"
          tone="highlight"
          size="compact"
        />
      ) : (
        <View style={[styles.circle, disabled && styles.disabled]}>
          <GalleryIconButton {...allArtworks} label={label} tone="accent" />
        </View>
      )}
      {(onEdit || opening) && (
        <GalleryButton
          label="Edit Wall"
          icon="pencil"
          variant="filled"
          tone="highlight"
          size="compact"
          progress={saving ? "Saving wall changes…" : refreshing ? "Refreshing wall" : undefined}
          disabled={disabled || saving || !onEdit}
          onPress={() => onEdit?.()}
        />
      )}
    </TabActions>
  );
}

const styles = StyleSheet.create({
  circle: { borderRadius: Radius.full, backgroundColor: Gallery.highlight },
  disabled: { opacity: 0.5 },
});
