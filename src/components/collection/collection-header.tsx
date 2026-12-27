import { router } from "expo-router";
import { StyleSheet, View } from "react-native";

import { friendStat, ProfileHeader } from "@/components/social/profile-header";
import { Gallery, Radius, Spacing } from "@/constants/theme";
import { useLocalProfile } from "@/lib/account/local-profile";
import { useLocalOwner } from "@/lib/account/owner-store";
import { useFriends } from "@/lib/social/use-friends";
import { useSocialQuery } from "@/lib/social/use-social-query";
import { useSocialSession } from "@/lib/social/use-social-session";

import { api } from "../../../convex/_generated/api";
import { GalleryButton } from "./gallery-button";
import { GalleryIconButton } from "./gallery-icon-button";

export function CollectionHeader({
  artworkCount = 0,
  visitCount = 0,
  loading = false,
}: {
  artworkCount?: number;
  visitCount?: number;
  loading?: boolean;
}) {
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
  return (
    <View>
      <View style={styles.actions}>
        {(guest || profile) && (
          <GalleryIconButton label="Edit Profile" icon="pencil" onPress={() => router.push("/edit-profile")} />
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
      <ProfileHeader
        identity={
          opening
            ? undefined
            : {
                name: identity?.name ?? (guest ? "Guest" : "Your collection"),
                subtitle: guest ? undefined : status,
                profile: identity ?? undefined,
              }
        }
        stats={[
          { noun: "artwork", count: loading ? undefined : artworkCount },
          { noun: "visit", count: loading ? undefined : visitCount },
          ...(guest
            ? []
            : friendStat(friends, () => router.push({ pathname: "/people", params: { filter: "friends" } }))),
        ]}
      >
        {!guest && session.status === "profile-required" && (
          <View style={styles.create}>
            <GalleryButton
              label="Create profile"
              variant="filled"
              fullWidth
              onPress={() => router.push("/create-profile")}
            />
          </View>
        )}
      </ProfileHeader>
    </View>
  );
}

const styles = StyleSheet.create({
  actions: {
    flexDirection: "row",
    alignSelf: "flex-end",
    marginRight: Spacing.three,
    paddingHorizontal: Spacing.one,
    borderRadius: Radius.full,
    backgroundColor: Gallery.surface,
  },
  create: { paddingBottom: Spacing.three },
});
