import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { WallBackdrop } from "@/components/collection/collection-tabs";
import { WallGallery } from "@/components/collection/wall-gallery";
import { EmptyState } from "@/components/empty-state";
import { EmptyFrames } from "@/components/empty-state-art";
import { Spacing } from "@/constants/theme";
import type { PublicWall } from "@/lib/social/types";

export function PublicWallView({
  wall,
  viewport,
  arrangedBy,
  onSelect,
}: {
  wall: PublicWall;
  viewport: number;
  arrangedBy?: string;
  onSelect: (item: PublicWall["items"][number]) => void;
}) {
  const [width, setWidth] = useState(0);
  const { left, right } = useSafeAreaInsets();
  if (wall.items.length === 0) {
    return (
      <View
        style={{
          paddingLeft: left + Spacing.three,
          paddingRight: right + Spacing.three,
          paddingVertical: Spacing.four,
        }}
      >
        <WallBackdrop wallpaper={wall} minHeight={viewport} />
        <EmptyState
          compact
          title="No artworks on this wall yet."
          detail={`${arrangedBy ?? "This person"} hasn’t added any artworks yet.`}
          visual={<EmptyFrames />}
        />
      </View>
    );
  }
  return (
    <View accessibilityLabel="Public collection wall" onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {width > 0 ? (
        <WallGallery
          width={width - left - right}
          wallpaper={wall}
          // Covers the screen below a short wall without growing the scrollable area.
          backgroundBottomInset={viewport}
          pieces={wall.items.map((item) => ({
            localId: item.itemId,
            layout: item.layout,
            artwork: item.artwork,
          }))}
          onSelect={(piece) => {
            const item = wall.items.find((row) => row.itemId === piece.localId);
            if (item) onSelect(item);
          }}
        />
      ) : (
        <WallBackdrop wallpaper={wall} />
      )}
    </View>
  );
}
