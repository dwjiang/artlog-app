import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@/components/motion-pressable";
import { ThemedText as Text, useTextScale } from "@/components/themed-text";
import { Gallery, Spacing } from "@/constants/theme";
import { exhibitionStatus, friendNames } from "@/lib/explore/exhibition-timing";
import type { Exhibition, ExploreMuseum } from "@/lib/explore/types";

import { CardBookmark, cardText, CardTitle } from "./card-bookmark";
import { ExhibitionStatusLine } from "./exhibition-status";
import { ExploreImage } from "./explore-image";
import { openExhibition } from "./explore-routes";
import { FRIEND_NAMES_LINE, FriendStack } from "./friend-stack";
import { WantToSeeButton } from "./want-to-see-button";

export const EXHIBITION_CARD_WIDTH = 216;

/**
 * A show in a sideways row: its artwork, title, museum, timing and the friends who want to see it. The row is as tall as
 * its tallest drawn card, so when any of its shows has friends, `friendsRoom` keeps their room on every card.
 */
export function ExhibitionCard({
  exhibition,
  museum,
  today,
  friendsRoom,
}: {
  exhibition: Exhibition;
  museum: ExploreMuseum | undefined;
  today: string;
  friendsRoom: boolean;
}) {
  const scale = useTextScale();
  const status = exhibitionStatus(exhibition, today);
  const friends = exhibition.friends.length > 0 ? `, ${friendNames(exhibition.friends)} want to see it` : "";
  return (
    <View style={[cardText.card, styles.card]}>
      <MotionPressable
        accessibilityRole="button"
        accessibilityLabel={`${exhibition.title}, ${museum?.name ?? ""}, ${status.label}${friends}`}
        onPress={() => openExhibition(exhibition.id)}
        style={[cardText.content, styles.card]}
      >
        <ExploreImage
          image={exhibition.image}
          subject={exhibition.category}
          seed={exhibition.title}
          style={styles.image}
        />
        <View style={[cardText.text, styles.text]}>
          <CardTitle>{exhibition.title}</CardTitle>
          {museum && (
            <Text style={styles.museum} numberOfLines={1}>
              {museum.name}
            </Text>
          )}
          <ExhibitionStatusLine status={status} />
        </View>
        {friendsRoom && (
          <View style={[styles.friends, { minHeight: 2 * FRIEND_NAMES_LINE * scale }]}>
            <FriendStack friends={exhibition.friends} size={20} avatars={2} />
          </View>
        )}
      </MotionPressable>
      <CardBookmark imageHeight={EXHIBITION_CARD_WIDTH}>
        <WantToSeeButton exhibition={exhibition} />
      </CardBookmark>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { width: EXHIBITION_CARD_WIDTH },
  friends: { paddingHorizontal: Spacing.three },
  image: { width: EXHIBITION_CARD_WIDTH, height: EXHIBITION_CARD_WIDTH },
  text: { gap: 2 },
  museum: { fontSize: 14, lineHeight: 21, color: Gallery.muted },
});
