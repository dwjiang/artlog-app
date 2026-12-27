import type { ComponentRef, ReactNode, Ref } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";

import { TabActions } from "@/components/collection/collection-tabs";
import { ButtonGhost, Ghost, LoadingSkeleton } from "@/components/loading-skeleton";
import { MotionPressable } from "@/components/motion-pressable";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, Spacing } from "@/constants/theme";
import { suggestionReasonText } from "@/lib/social/presentation";
import type { Mention, PublicProfile } from "@/lib/social/types";
import type { AvatarId } from "@/shared/social/avatars";

import { ProfileAvatar } from "./profile-avatar";
import { ProfileBio } from "./profile-bio";
import { SuggestionReasonLine } from "./suggested-people";

type ProfileIdentity = {
  name: string;
  subtitle?: string;
  avatarPhotoUrl?: string;
  profile?: { photoUrl?: string; avatar?: AvatarId; bio?: string; bioMentions?: readonly Mention[] };
};
/** A count left undefined is still loading. */
type ProfileStat = { noun: string; count?: number; onPress?: () => void };

const AVATAR_SIZE = 72;

function ProfileStats({ stats }: { stats: ProfileStat[] }) {
  const countsLoading = stats.some((stat) => stat.count === undefined);
  const row = (
    <View style={styles.stats}>
      {stats.map(({ noun, count, onPress }) => {
        const label = count === 1 ? noun : `${noun}s`;
        const content = (
          <>
            {count === undefined ? (
              <Ghost width={16} height={14} />
            ) : (
              <Text variant="secondary" style={{ fontWeight: "600" }}>
                {count}
              </Text>
            )}
            <Text variant="secondary" style={{ color: Gallery.muted }}>
              {label}
            </Text>
          </>
        );
        return onPress && count !== undefined ? (
          <MotionPressable
            key={noun}
            accessibilityRole="button"
            accessibilityLabel={`${count} ${label}`}
            onPress={onPress}
            style={styles.stat}
          >
            {content}
          </MotionPressable>
        ) : (
          <View
            key={noun}
            accessible={count !== undefined}
            accessibilityLabel={count === undefined ? undefined : `${count} ${label}`}
            style={styles.stat}
          >
            {content}
          </View>
        );
      })}
    </View>
  );
  return countsLoading ? <LoadingSkeleton label="Loading counts">{row}</LoadingSkeleton> : row;
}

/** Leaving `identity` undefined draws the loading state. */
export function ProfileHeader({
  identity,
  stats,
  headingRef,
  onHeadingLayout,
  children,
}: {
  identity?: ProfileIdentity;
  stats: ProfileStat[];
  headingRef?: Ref<ComponentRef<typeof Text>>;
  onHeadingLayout?: () => void;
  children?: ReactNode;
}) {
  const large = useWindowDimensions().fontScale >= 1.6;
  const { bio, bioMentions } = identity?.profile ?? {};
  return (
    <View style={styles.header}>
      {identity ? (
        <View style={[styles.identity, large && styles.stacked]}>
          <ProfileAvatar
            name={identity.profile ? identity.name : undefined}
            photoUrl={identity.profile ? identity.profile.photoUrl : identity.avatarPhotoUrl}
            avatar={identity.profile?.avatar}
            size={AVATAR_SIZE}
          />
          <View style={!large && { flex: 1 }}>
            <Text
              ref={headingRef}
              variant={large ? "section" : "display"}
              accessibilityRole="header"
              onLayout={onHeadingLayout}
            >
              {identity.name}
            </Text>
            {identity.subtitle && (
              <Text variant="secondary" style={{ color: Gallery.muted }}>
                {identity.subtitle}
              </Text>
            )}
          </View>
        </View>
      ) : (
        <LoadingSkeleton label="Opening profile…">
          {/* Margins fill each ghost out to its text's line height, so loading and loaded headers match. */}
          <View style={styles.identity}>
            <Ghost width={AVATAR_SIZE} height={AVATAR_SIZE} round />
            <View style={{ flex: 1 }}>
              <Ghost width="70%" height={27} style={{ marginVertical: 6 }} />
              <Ghost width="40%" height={13} style={{ marginVertical: 4 }} />
            </View>
          </View>
        </LoadingSkeleton>
      )}
      {bio && (
        <View style={styles.bio}>
          <ProfileBio text={bio} mentions={bioMentions} />
        </View>
      )}
      <ProfileStats stats={stats} />
      {children}
    </View>
  );
}

/** The friend count while it loads or once the viewer may read it, and no stat where they can't. */
export function friendStat(
  friends: { data?: readonly unknown[] | null; loading: boolean },
  onPress: () => void,
): ProfileStat[] {
  return friends.loading || friends.data ? [{ noun: "friend", count: friends.data?.length, onPress }] : [];
}

/** “Friends with Ana and 2 others” on someone else's profile, led by the first two friends you share. */
export function MutualFriends({ friends, onPress }: { friends: PublicProfile[]; onPress: () => void }) {
  if (friends.length === 0) return null;
  const reason = { kind: "mutual" as const, count: friends.length, friends: friends.slice(0, 2) };
  return (
    <MotionPressable
      accessibilityRole="button"
      accessibilityLabel={suggestionReasonText(reason)}
      onPress={onPress}
      style={{ alignSelf: "flex-start", minHeight: 44, justifyContent: "center" }}
    >
      <SuggestionReasonLine reason={reason} />
    </MotionPressable>
  );
}

export function ProfileActionsSkeleton() {
  return (
    <TabActions>
      <LoadingSkeleton label="Loading profile actions…">
        <ButtonGhost />
      </LoadingSkeleton>
    </TabActions>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: Spacing.content, paddingTop: Spacing.one },
  identity: { flexDirection: "row", alignItems: "center", gap: 14 },
  stacked: { flexDirection: "column", alignItems: "flex-start" },
  bio: { marginTop: Spacing.compact },
  stats: { flexDirection: "row", flexWrap: "wrap", columnGap: Spacing.three },
  // A line of text in a tap target, whose empty height is the space above and below the counts.
  stat: { flexDirection: "row", alignItems: "center", gap: 5, minWidth: 44, minHeight: 44 },
});
