import { router } from "expo-router";
import { View, useWindowDimensions } from "react-native";

import { Ghost, LoadingSkeleton } from "@/components/loading-skeleton";
import { ProfileAvatar } from "@/components/social/profile-avatar";
import { ProfileBio } from "@/components/social/profile-bio";
import { friendStat, ProfileStats } from "@/components/social/profile-header";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, Radius } from "@/constants/theme";
import { useLocalProfile } from "@/lib/account/local-profile";
import { useLocalOwner } from "@/lib/account/owner-store";
import { useFriends } from "@/lib/social/use-friends";
import { useSocialQuery } from "@/lib/social/use-social-query";
import { useSocialSession } from "@/lib/social/use-social-session";

import { api } from "../../../convex/_generated/api";
import { GalleryButton } from "./gallery-button";
import { GalleryIconButton } from "./gallery-icon-button";

const AVATAR_SIZE = 56;

export function CollectionHeader({
  artworkCount = 0,
  visitCount = 0,
  loading = false,
}: {
  artworkCount?: number;
  visitCount?: number;
  loading?: boolean;
}) {
  const { fontScale } = useWindowDimensions();
  const session = useSocialSession();
  const localProfile = useLocalProfile();
  const guest = !useLocalOwner().startsWith("account:");
  const { data: profile, error: profileError } = useSocialQuery(
    api.profiles.mine,
    !guest && session.status === "ready" ? {} : "skip",
    session.key,
  );
  const friends = useFriends(session, session.profileId);
  const status = profile
    ? `@${profile.username}`
    : session.status === "offline"
      ? "Offline · saved on this iPhone"
      : session.status === "profile-required"
        ? "Create a profile to share your wall"
        : session.status === "error" || profileError || profile === null
          ? "Profile unavailable"
          : undefined;
  const identity = guest ? localProfile : profile;
  const opening = guest ? localProfile.loading : status === undefined;
  const stats = [
    { noun: "artwork", count: loading ? undefined : artworkCount },
    { noun: "visit", count: loading ? undefined : visitCount },
    ...(guest ? [] : friendStat(friends, () => router.push({ pathname: "/people", params: { filter: "friends" } }))),
  ];
  return (
    <View style={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 15 }}>
      <View
        style={{
          borderRadius: Radius.panel,
          backgroundColor: Gallery.surface,
          paddingTop: 16,
          paddingLeft: 16,
          paddingRight: 10,
          paddingBottom: 5,
          gap: 14,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
          {opening ? (
            <LoadingSkeleton label="Opening profile…" style={{ flex: 1 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <Ghost width={AVATAR_SIZE} height={AVATAR_SIZE} round />
                <View style={{ flex: 1, gap: 8 }}>
                  <Ghost width="70%" height={21} />
                  <Ghost width="50%" height={12} />
                </View>
              </View>
            </LoadingSkeleton>
          ) : (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
                flexGrow: 1,
                width: AVATAR_SIZE + 10 + 98 * fontScale,
                maxWidth: "100%",
              }}
            >
              <ProfileAvatar
                name={identity?.name}
                photoUrl={identity?.photoUrl}
                avatar={identity?.avatar}
                size={AVATAR_SIZE}
              />
              <View style={{ flex: 1, gap: 2 }}>
                <Text
                  accessibilityRole="header"
                  variant="section"
                  style={fontScale < 1.6 && { fontSize: 25, lineHeight: 31, letterSpacing: -0.8 }}
                >
                  {identity?.name ?? (guest ? "Guest" : "Your collection")}
                </Text>
                {!guest && status && (
                  <Text variant="secondary" style={{ color: Gallery.muted }}>
                    {status}
                  </Text>
                )}
              </View>
            </View>
          )}
          <View style={{ flexDirection: "row", gap: 5, marginLeft: "auto" }}>
            {(guest || profile) && (
              <View style={{ backgroundColor: Gallery.fill, borderRadius: Radius.full }}>
                <GalleryIconButton label="Edit Profile" icon="pencil" onPress={() => router.push("/edit-profile")} />
              </View>
            )}
            {profile && (
              <GalleryIconButton
                label="Share Profile"
                icon="square.and.arrow.up"
                onPress={() => router.push({ pathname: "/share-profile", params: { profileId: profile.profileId } })}
              />
            )}
            <GalleryIconButton label="Settings" icon="gearshape" onPress={() => router.push("/settings")} />
          </View>
        </View>
        {profile?.bio && <ProfileBio text={profile.bio} mentions={profile.bioMentions} />}
        {!guest && session.status === "profile-required" && (
          <GalleryButton
            label="Create profile"
            variant="filled"
            fullWidth
            onPress={() => router.push("/create-profile")}
          />
        )}
        <View style={{ borderTopWidth: 1, borderTopColor: Gallery.separator }}>
          <ProfileStats stats={stats} compact />
        </View>
      </View>
    </View>
  );
}
