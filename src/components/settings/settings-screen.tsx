import Constants from "expo-constants";
import { Image } from "expo-image";
import { router } from "expo-router";
import { View } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { MotionPressable } from "@/components/motion-pressable";
import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { ProfileAvatar } from "@/components/social/profile-avatar";
import { ThemedText } from "@/components/themed-text";
import { Gallery, GroupedPanel } from "@/constants/theme";
import { useLocalProfile } from "@/lib/account/local-profile";
import { signInRoute } from "@/lib/account/sign-in-context";
import { useAccount } from "@/lib/account/use-account";
import { openLegalPage } from "@/lib/legal-links";
import { useSocialQuery } from "@/lib/social/use-social-query";
import { useSocialSession } from "@/lib/social/use-social-session";

import { api } from "../../../convex/_generated/api";
import { SettingsGroup, SettingsRow } from "./settings-group";

function GuestAvatar() {
  const local = useLocalProfile();
  return <ProfileAvatar size={52} name={local.name} photoUrl={local.photoUrl} avatar={local.avatar} />;
}

export function SettingsScreen() {
  const { account } = useAccount();
  const session = useSocialSession();
  const { data: profile } = useSocialQuery(
    api.profiles.mine,
    account?.linked && session.status === "ready" ? {} : "skip",
    session.key,
  );
  const detail = (section: string) => () => router.push({ pathname: "/settings-detail", params: { section } });
  const accountName = account?.linked ? (profile?.name ?? "Your Artlog account") : "Your Collection";
  const accountDetail = account?.linked
    ? profile
      ? `@${profile.username}`
      : account.email
    : "Automatic backup for this iPhone";
  return (
    <SafeAreaScrollView
      style={{ flex: 1, backgroundColor: Gallery.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ paddingHorizontal: 14, paddingTop: 12, paddingBottom: 28, gap: 14 }}
    >
      <View style={{ ...GroupedPanel, padding: 16, gap: 12 }}>
        <MotionPressable
          accessibilityRole="button"
          accessibilityLabel={accountName}
          accessibilityHint={account?.linked ? "Manage your Artlog account" : "Manage your data"}
          onPress={detail("account")}
          style={{ flexDirection: "row", alignItems: "center", gap: 13 }}
        >
          {account?.linked || account === undefined ? (
            <ProfileAvatar name={profile?.name} photoUrl={profile?.photoUrl} avatar={profile?.avatar} size={52} />
          ) : (
            <GuestAvatar />
          )}
          <View style={{ flex: 1, gap: 4 }}>
            <ThemedText variant="section" style={{ fontSize: 21 }}>
              {accountName}
            </ThemedText>
            {!!accountDetail && (
              <ThemedText variant="metadata" themeColor="textSecondary" style={{ fontSize: 13 }}>
                {accountDetail}
              </ThemedText>
            )}
          </View>
          <Image
            source="sf:chevron.right"
            tintColor={Gallery.muted}
            style={{ width: 13, height: 13 }}
            accessible={false}
          />
        </MotionPressable>
        {!account?.linked && (
          <>
            <ThemedText style={{ fontSize: 15, lineHeight: 22 }} themeColor="textSecondary">
              Sign in to share your wall and connect with friends.
            </ThemedText>
            <GalleryButton
              label="Sign in"
              variant="filled"
              fullWidth
              onPress={() => router.push(signInRoute("account"))}
            />
          </>
        )}
      </View>
      <SettingsGroup title="App">
        <SettingsRow label="General" icon="gearshape" onPress={detail("general")} />
        <SettingsRow label="Notifications" icon="bell" tone="peach" onPress={detail("notifications")} />
        <SettingsRow label="Widgets" icon="square.grid.2x2" tone="mint" onPress={() => router.push("/widgets")} />
        {account?.linked && (
          <SettingsRow label="Leaderboards" icon="trophy" tone="butter" onPress={detail("leaderboards")} />
        )}
      </SettingsGroup>
      <SettingsGroup title="Legal">
        <SettingsRow label="About" icon="info.circle" tone="lilac" onPress={detail("about")} />
        <SettingsRow
          label="Privacy Policy"
          icon="lock"
          tone="lilac"
          external
          onPress={() => void openLegalPage("privacy")}
        />
        <SettingsRow
          label="Terms of Service"
          icon="doc.text"
          tone="lilac"
          external
          onPress={() => void openLegalPage("terms")}
        />
      </SettingsGroup>
      <SettingsGroup title="Support">
        <SettingsRow label="Send Feedback" icon="envelope" onPress={() => router.push("/send-feedback")} />
      </SettingsGroup>
      <ThemedText variant="metadata" themeColor="textSecondary" style={{ textAlign: "center" }}>
        Artlog · Version {Constants.expoConfig?.version ?? Constants.nativeAppVersion ?? "Unknown"}
      </ThemedText>
      {__DEV__ && (
        <SettingsGroup title="Developer">
          <SettingsRow
            label="Developer Tools"
            icon="wrench.and.screwdriver"
            tone="stone"
            onPress={detail("developer")}
          />
        </SettingsGroup>
      )}
    </SafeAreaScrollView>
  );
}
