import type { ComponentRef, ReactNode, Ref } from "react";
import { View, useWindowDimensions, type ViewStyle } from "react-native";

import { ButtonGhost, Ghost, LoadingSkeleton } from "@/components/loading-skeleton";
import { MotionPressable } from "@/components/motion-pressable";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, GroupedPanel, Spacing } from "@/constants/theme";
import { suggestionReasonText } from "@/lib/social/presentation";
import type { Mention, PublicProfile } from "@/lib/social/types";
import type { AvatarId } from "@/shared/social/avatars";

import { ProfileAvatar } from "./profile-avatar";
import { ProfileBio } from "./profile-bio";
import { socialStyles } from "./social-styles";
import { SuggestionReasonLine } from "./suggested-people";

type ProfileIdentity = {
  name: string;
  subtitle?: string;
  avatarPhotoUrl?: string;
  profile?: { photoUrl?: string; avatar: AvatarId; bio?: string; bioMentions?: readonly Mention[] };
};
/** A count left undefined is still loading. */
type ProfileStat = { noun: string; count?: number; onPress?: () => void };

const AVATAR_SIZE = 84;

export function ProfileStats({ stats, compact = false }: { stats: ProfileStat[]; compact?: boolean }) {
  const { fontScale } = useWindowDimensions();
  const stack = compact && fontScale >= 1.6;
  const countsLoading = stats.some((stat) => stat.count === undefined);
  const style: ViewStyle = compact
    ? {
        ...(!stack && { flex: 1 }),
        flexDirection: "row",
        flexWrap: "wrap",
        gap: 5,
        alignItems: "center",
        alignContent: "center",
        justifyContent: "center",
        minHeight: 44,
        minWidth: 44,
      }
    : { alignItems: "center", maxWidth: "100%" };
  const statRow = (
    <View
      style={{
        alignSelf: "stretch",
        flexDirection: stack ? "column" : "row",
        flexWrap: "wrap",
        justifyContent: "center",
        columnGap: compact ? 0 : 36,
        rowGap: compact ? 0 : 12,
      }}
    >
      {stats.map(({ noun, count, onPress }, index) => {
        const label = count === 1 ? noun : `${noun}s`;
        const content = (
          <>
            {compact && !stack && index > 0 && (
              <View
                style={{ position: "absolute", left: 0, width: 1, height: 20, backgroundColor: Gallery.separator }}
              />
            )}
            {count === undefined ? (
              <Ghost width={compact ? 22 : 32} height={compact ? 20 : 39} />
            ) : (
              <Text variant={compact ? "section" : "display"}>{count}</Text>
            )}
            <Text
              variant={compact ? "secondary" : undefined}
              style={compact ? { color: Gallery.muted } : socialStyles.caption}
            >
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
            style={[style, { minWidth: 44 }]}
          >
            {content}
          </MotionPressable>
        ) : (
          <View
            key={noun}
            accessible={count !== undefined}
            accessibilityLabel={count === undefined ? undefined : `${count} ${label}`}
            style={style}
          >
            {content}
          </View>
        );
      })}
    </View>
  );
  return countsLoading ? (
    <LoadingSkeleton label="Loading counts" style={{ alignSelf: "stretch" }}>
      {statRow}
    </LoadingSkeleton>
  ) : (
    statRow
  );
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
  return (
    <View
      style={{
        ...GroupedPanel,
        marginHorizontal: Spacing.three,
        marginVertical: Spacing.compact,
        gap: Spacing.compact,
        alignItems: "center",
      }}
    >
      {identity ? (
        <>
          <ProfileAvatar
            name={identity.profile ? identity.name : undefined}
            photoUrl={identity.profile ? identity.profile.photoUrl : identity.avatarPhotoUrl}
            avatar={identity.profile?.avatar}
            size={AVATAR_SIZE}
          />
          <View style={{ alignSelf: "stretch", alignItems: "center", gap: 6 }}>
            <View style={{ alignItems: "center" }}>
              <Text
                ref={headingRef}
                variant={large ? "section" : "display"}
                accessibilityRole="header"
                style={{ textAlign: "center" }}
                onLayout={onHeadingLayout}
              >
                {identity.name}
              </Text>
              {identity.subtitle && (
                <Text style={[socialStyles.caption, { textAlign: "center" }]}>{identity.subtitle}</Text>
              )}
            </View>
            {identity.profile
              && (identity.profile.bio ? (
                <ProfileBio text={identity.profile.bio} mentions={identity.profile.bioMentions} />
              ) : (
                <Text style={{ fontSize: 16, lineHeight: 24, fontStyle: "italic", color: Gallery.muted }}>No bio</Text>
              ))}
          </View>
        </>
      ) : (
        <LoadingSkeleton label="Opening profile…">
          {/* Margins fill each ghost out to its text's line height, so loading and loaded headers match. */}
          <View style={{ alignItems: "center", gap: 12 }}>
            <Ghost width={AVATAR_SIZE} height={AVATAR_SIZE} round />
            <View style={{ alignItems: "center", gap: 6 }}>
              <View style={{ alignItems: "center" }}>
                <Ghost width={180} height={26} style={{ marginVertical: 6.5 }} />
                <Ghost width={96} height={12} style={{ marginVertical: 3 }} />
              </View>
              <Ghost width={220} height={14} style={{ marginVertical: 5 }} />
            </View>
          </View>
        </LoadingSkeleton>
      )}
      <ProfileStats stats={stats} />
      {children && <View style={{ alignSelf: "stretch" }}>{children}</View>}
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
      style={{ alignSelf: "center", minHeight: 44, justifyContent: "center" }}
    >
      <SuggestionReasonLine reason={reason} />
    </MotionPressable>
  );
}

/** The friendship action while someone else's profile loads. */
export function ProfileActionsSkeleton() {
  return (
    <LoadingSkeleton label="Loading profile actions…">
      <ButtonGhost />
    </LoadingSkeleton>
  );
}
