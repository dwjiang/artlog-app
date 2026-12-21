import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@/components/motion-pressable";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, Radius, Typography } from "@/constants/theme";
import { exhibitionStatus, friendNames, isClosed } from "@/lib/explore/exhibition-timing";
import type { Exhibition, ExploreMuseum } from "@/lib/explore/types";

import { ExhibitionStatusLine } from "./exhibition-status";
import { ExploreImage } from "./explore-image";
import { openExhibition } from "./explore-routes";
import { FriendStack } from "./friend-stack";
import { listStyles } from "./list-styles";
import { WantToSeeButton } from "./want-to-see-button";

/**
 * A show as a list row, with Want to see; a closed show recedes into gray. `museum` adds the museum's name to the status
 * line, for lists that mix museums.
 */
export function ExhibitionRow({
  exhibition,
  today,
  museum,
  thumbnail = 72,
  first = false,
  last = false,
}: {
  exhibition: Exhibition;
  today: string;
  museum?: ExploreMuseum;
  thumbnail?: number;
  first?: boolean;
  last?: boolean;
}) {
  const status = exhibitionStatus(exhibition, today);
  const closed = isClosed(exhibition, today);
  const place = museum ? `, ${museum.name}` : "";
  const friends = exhibition.friends.length > 0 ? `, ${friendNames(exhibition.friends)} want to see it` : "";
  return (
    <View style={[listStyles.row, first && listStyles.first, last && listStyles.last]}>
      <MotionPressable
        accessibilityRole="button"
        accessibilityLabel={`${exhibition.title}, ${status.label}${place}${friends}`}
        onPress={() => openExhibition(exhibition.id)}
        style={listStyles.rowContent}
      >
        <View style={[styles.thumbnail, { width: thumbnail, height: thumbnail }, closed && styles.closedImage]}>
          <ExploreImage
            image={exhibition.image}
            subject={exhibition.category}
            seed={exhibition.title}
            style={StyleSheet.absoluteFill}
          />
          {closed && <View style={styles.grayscale} />}
        </View>
        <View style={[styles.text, !last && listStyles.separator]}>
          <Text style={[styles.title, closed && styles.closedTitle]}>{exhibition.title}</Text>
          <ExhibitionStatusLine status={status} detail={museum?.name} />
          <FriendStack friends={exhibition.friends} />
        </View>
      </MotionPressable>
      <View style={[listStyles.accessory, !last && listStyles.separator]}>
        <WantToSeeButton exhibition={exhibition} closed={closed} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  thumbnail: { borderRadius: Radius.card, marginVertical: 10, overflow: "hidden" },
  text: { flex: 1, alignSelf: "stretch", justifyContent: "center", gap: 4, paddingVertical: 10 },
  title: { ...Typography.button, color: Gallery.ink },
  closedImage: { opacity: 0.55 },
  // A colorless layer in saturation blend keeps only the brightness below it; RN's grayscale filter is off on iOS.
  grayscale: { position: "absolute", inset: 0, backgroundColor: "white", mixBlendMode: "saturation" },
  closedTitle: { color: Gallery.muted },
});
