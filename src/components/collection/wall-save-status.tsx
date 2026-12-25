import { View, type ViewStyle } from "react-native";

import { LoadingRing } from "@/components/loading-ring";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, Spacing } from "@/constants/theme";
import type { useCollectionWall } from "@/lib/wall/use-collection-wall";
import { isWallConflict } from "@/lib/wall/wall-save-error";

import { GalleryButton } from "./gallery-button";

/** Why the wall didn't save, with a way to retry or drop the change, and the ring while it saves. */
export function WallSaveStatus({
  wall,
  onSave,
  style,
}: {
  wall: ReturnType<typeof useCollectionWall>;
  onSave: () => Promise<void>;
  style: ViewStyle;
}) {
  return (
    <>
      {wall.error && (
        <View style={style}>
          <Text accessibilityRole="alert" style={{ color: Gallery.destructive }}>
            {wall.error}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: Spacing.three }}>
            <GalleryButton
              label="Retry"
              disabled={wall.saving}
              onPress={() => void (wall.layoutDraft ? onSave() : wall.refresh())}
            />
            {wall.layoutDraft && isWallConflict(wall.error) && (
              <GalleryButton
                label="Discard unsaved change"
                disabled={wall.saving}
                onPress={() => {
                  wall.repository.discardDrafts();
                  wall.setError(undefined);
                }}
              />
            )}
          </View>
        </View>
      )}
      {wall.saving && <LoadingRing accessibilityLabel="Saving wall changes…" />}
    </>
  );
}
