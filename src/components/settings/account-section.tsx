import { router } from "expo-router";
import { Alert } from "react-native";

import {
  GroupedButtons,
  GroupedFooter,
  GroupedSection,
  ListButton,
  NavigationRow,
  ValueRow,
} from "@/components/grouped-list";
import { signInRoute } from "@/lib/account/sign-in-context";
import { useAccount } from "@/lib/account/use-account";
import { useSocialSession } from "@/lib/social/use-social-session";

export function AccountSection() {
  const { account, signedIn, busy, operation, error, deviceFailed, signOut, deleteAccount } = useAccount();
  const deleting = operation === "auth.delete_account";
  const confirmDelete = (title: string, message: string, action: string) =>
    Alert.alert(title, message, [
      { text: "Cancel", style: "cancel" },
      {
        text: action,
        style: "destructive",
        onPress: () => {
          void deleteAccount();
        },
      },
    ]);
  const session = useSocialSession();
  const profileRequired = session.status === "profile-required";
  // Offline or after a failed account check, the account query never resolves; a guest gets sign-in instead of an
  // endless indicator, and a signed-in person the reason their account's actions are off.
  const accountUnreachable = session.offline || session.status === "error" || deviceFailed;
  const status = error ? <GroupedFooter tone="destructive">{error}</GroupedFooter> : undefined;
  if (!signedIn) {
    return (
      <>
        <GroupedSection>
          <NavigationRow label="Edit Profile" onPress={() => router.push("/edit-profile")} />
        </GroupedSection>
        <GroupedButtons
          footer={status}
          textActions={
            (account || deleting) && (
              <ListButton
                label="Delete my data"
                variant="text"
                busy={deleting}
                destructive
                disabled={busy}
                onPress={() =>
                  confirmDelete(
                    "Delete your data?",
                    "Your collection, visits and photos will be erased from this iPhone and from Artlog. This can’t be undone.",
                    "Delete",
                  )
                }
              />
            )
          }
        >
          <ListButton
            label="Sign in"
            variant="filled"
            busy={(account === undefined && !accountUnreachable) || (busy && !deleting)}
            disabled={busy}
            onPress={() => router.push(signInRoute("account"))}
          />
        </GroupedButtons>
      </>
    );
  }
  const appleConfirmation =
    account?.provider === "apple"
      ? " Apple will then ask you to confirm, so Artlog stops using your Apple Account."
      : "";
  return (
    <>
      {account?.email && (
        <GroupedSection>
          <ValueRow label="Email" value={account.email} />
        </GroupedSection>
      )}
      <GroupedSection
        footer={
          status
          ?? (!account && accountUnreachable && (
            <GroupedFooter>Couldn’t load your account. Check your connection and try again.</GroupedFooter>
          ))
        }
      >
        <NavigationRow
          label={profileRequired ? "Create Profile" : "Edit Profile"}
          onPress={() => router.push(profileRequired ? "/create-profile" : "/edit-profile")}
        />
        {session.status === "ready" && (
          <NavigationRow label="Blocked People" onPress={() => router.push("/blocked-people")} />
        )}
      </GroupedSection>
      <GroupedButtons
        textActions={
          <ListButton
            label="Delete account"
            variant="text"
            busy={deleting}
            destructive
            disabled={busy || !account}
            onPress={() =>
              confirmDelete(
                "Delete account?",
                `Your profile, posts and collection will be erased from Artlog and this iPhone, and your other devices will be signed out.${appleConfirmation} This can’t be undone.`,
                "Delete Account",
              )
            }
          />
        }
      >
        <ListButton
          label="Sign out"
          busy={operation === "auth.sign_out"}
          disabled={busy || !account}
          onPress={() =>
            Alert.alert(
              "Sign out of Artlog?",
              "Your saved artworks remain on this iPhone. Sign in again to share and connect.",
              [
                { text: "Cancel", style: "cancel" },
                {
                  text: "Sign Out",
                  style: "destructive",
                  onPress: () => {
                    void signOut();
                  },
                },
              ],
            )
          }
        />
      </GroupedButtons>
    </>
  );
}
