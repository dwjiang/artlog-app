import { useAction } from "convex/react";
import { ConvexError } from "convex/values";
import { router } from "expo-router";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { SettingsGroup } from "@/components/settings/settings-group";
import { CancelToolbar, CommitToolbar } from "@/components/sheet-controls";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, PanelLayout, Spacing } from "@/constants/theme";
import { useDiscardEditsGuard } from "@/hooks/use-discard-edits-guard";
import { setLocalProfileName, setLocalProfilePicture, useLocalProfile } from "@/lib/account/local-profile";
import { captureOwner, useLocalOwner, useOwnerIdentityGeneration } from "@/lib/account/owner-store";
import { reportError } from "@/lib/observability";
import { profilePictureArgs, shownPicture, useProfilePictureDraft } from "@/lib/social/profile-picture";
import { matchesProfileText, profileTextArgs } from "@/lib/social/profile-text";
import { needsToJoin } from "@/lib/social/social-status";
import type { PublicProfile } from "@/lib/social/types";
import { useSocialQuery } from "@/lib/social/use-social-query";
import { useSocialSession } from "@/lib/social/use-social-session";
import { canSubmitUsername, useUsernameCheck } from "@/lib/social/use-username-check";
import { showToast } from "@/lib/ui/toast";
import { LIMITS } from "@/shared/journal/limits";
import { socialErrorMessage } from "@/shared/social/errors";

import { api } from "../../../convex/_generated/api";
import { BioField, ProfileField, UsernameField } from "./profile-fields";
import { ProfilePictureField } from "./profile-picture-field";
import { SocialGate, SocialState, StateScreen } from "./social-state";

export function EditProfileScreen() {
  const guest = !useLocalOwner().startsWith("account:");
  // The draft and its save belong to one account, so a switch starts the form over.
  const identity = useOwnerIdentityGeneration();
  return guest ? <GuestProfileForm /> : <AccountProfileScreen key={identity} />;
}

function AccountProfileScreen() {
  const session = useSocialSession();
  const mine = useSocialQuery(api.profiles.mine, session.status === "ready" ? {} : "skip", session.key);
  // A dropped connection clears the read, but replacing the open form would lose its edits and its save's result.
  const [loaded, setLoaded] = useState<PublicProfile | null>();
  if (mine.data !== undefined && mine.data !== loaded) setLoaded(mine.data);
  const profile = mine.data === undefined ? loaded : mine.data;
  if (needsToJoin(session.status) || (session.status !== "ready" && profile === undefined)) {
    return (
      <ProfileStateSheet>
        <SocialGate session={session} />
      </ProfileStateSheet>
    );
  }
  if (profile === null) {
    return (
      <ProfileStateSheet>
        <SocialState
          title="Profile unavailable."
          detail="Your profile is no longer available for this account."
          action="Back"
          onAction={() => router.back()}
        />
      </ProfileStateSheet>
    );
  }
  if (!profile) {
    return (
      <ProfileStateSheet>
        <SocialState
          title={mine.error ? "Couldn’t load your profile." : "Opening your profile…"}
          loading={!mine.error}
          action={mine.error ? "Try again" : undefined}
          onAction={mine.refresh}
        />
      </ProfileStateSheet>
    );
  }
  return <EditProfileForm profile={profile} scope={session.key} offline={session.offline} />;
}

export function EditProfileForm({
  profile,
  scope,
  offline = false,
}: {
  profile: PublicProfile;
  scope: string;
  offline?: boolean;
}) {
  const save = useAction(api.profilePhotos.save);
  const [initial] = useState({ name: profile.name, username: profile.username, bio: profile.bio ?? "" });
  const [name, setName] = useState(initial.name);
  const [username, setUsername] = useState(initial.username);
  const [bio, setBio] = useState(initial.bio);
  const { picture, choose } = useProfilePictureDraft();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // A save whose reply was lost can already have renamed the profile, and its own username checks as taken.
  const usernameChanged = username !== initial.username && username !== profile.username;
  // For the same reason, what such a save sent goes out again even if the person has undone it since, and leaving
  // without sending that undo asks first.
  const [attempted, setAttempted] = useState<{ name?: string; bio?: string; username?: string }>({});
  const draft = { name: name.trim(), username, bio: bio.trim() };
  const undone = !matchesProfileText({ ...draft, ...attempted }, draft);
  // Convex settles a save only once it reconnects, so a drop must not lock the person in the sheet.
  const locked = busy && !offline;
  const leave = useDiscardEditsGuard({
    edited: name !== initial.name || usernameChanged || bio !== initial.bio || !!picture || undone,
    busy: locked,
  });
  const check = useUsernameCheck(username, scope);
  const usernameBlocked = usernameChanged && !canSubmitUsername(check);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const submit = async () => {
    if (busy || !name.trim() || usernameBlocked) return;
    const owner = captureOwner();
    setBusy(true);
    setError(undefined);
    try {
      const pictureArgs = await profilePictureArgs(picture);
      if (!owner.isOwnerCurrent() || !mounted.current) return;
      const { name: sentName, ...changed } = profileTextArgs(initial, draft);
      setAttempted({ ...attempted, ...changed, ...(sentName !== initial.name && { name: sentName }) });
      await save({
        name: sentName,
        ...changed,
        ...("bio" in attempted && { bio: draft.bio }),
        ...("username" in attempted && { username }),
        ...pictureArgs,
      });
      if (owner.isOwnerCurrent() && mounted.current) {
        showToast("Profile updated. Your wall and visits are unchanged.");
        leave();
      }
    } catch (cause) {
      // The server's refusal is a reply: it stored nothing.
      if (cause instanceof ConvexError) setAttempted(attempted);
      reportError(cause, "profile.update");
      if (owner.isOwnerCurrent() && mounted.current) {
        setError(socialErrorMessage(cause) ?? "Your profile was not saved. Please try again.");
      }
    } finally {
      if (owner.isOwnerCurrent() && mounted.current) setBusy(false);
    }
  };
  const shown = shownPicture(profile, picture);
  return (
    <ProfileFormSheet
      busy={busy}
      locked={locked}
      error={error}
      canSave={!offline && !!name.trim() && !usernameBlocked}
      onSave={() => void submit()}
    >
      <ProfilePictureField name={name} shown={shown} disabled={busy} onChoose={choose} />
      <SettingsGroup>
        <ProfileField label="Name" value={name} onChangeText={setName} maxLength={LIMITS.name} editable={!busy} />
        <UsernameField
          value={username}
          onChangeText={setUsername}
          check={check}
          hint={usernameChanged ? undefined : "Friends and your profile QR code keep working if you change it."}
          editable={!busy}
        />
      </SettingsGroup>
      <BioField label="Bio" value={bio} onChangeText={setBio} editable={!busy} />
      <Text style={{ color: Gallery.muted, fontSize: 13, lineHeight: 18 }}>
        Your picture, name and bio appear on your public profile.
      </Text>
      {offline && (
        <Text style={{ color: Gallery.muted, fontSize: 13, lineHeight: 18 }}>
          Connect to the internet to save your profile.
        </Text>
      )}
    </ProfileFormSheet>
  );
}

/** A guest's name and picture, kept on this iPhone; a blank name shows them as Guest. */
function GuestProfileForm() {
  const localProfile = useLocalProfile();
  const [draft, setDraft] = useState<string>();
  const name = draft ?? localProfile.name ?? "";
  const { picture, choose, commit } = useProfilePictureDraft();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const leave = useDiscardEditsGuard({ edited: name !== (localProfile.name ?? "") || !!picture, busy });
  const submit = async () => {
    if (busy || localProfile.loading) return;
    setBusy(true);
    setError(undefined);
    let saving = "name";
    try {
      await setLocalProfileName(name);
      saving = "picture";
      await setLocalProfilePicture(picture);
      commit();
      leave();
    } catch (cause) {
      reportError(cause, "account.local_profile.save");
      setError(`Your ${saving} couldn’t be saved. Please try again.`);
      setBusy(false);
    }
  };
  const shown = shownPicture(localProfile, picture);
  return (
    <ProfileFormSheet busy={busy} error={error} canSave={!localProfile.loading} onSave={() => void submit()}>
      <ProfilePictureField
        name={name.trim() || undefined}
        shown={shown}
        disabled={busy || localProfile.loading}
        onChoose={choose}
      />
      <SettingsGroup>
        <ProfileField
          label="Name"
          value={name}
          onChangeText={setDraft}
          placeholder="Name or nickname"
          maxLength={LIMITS.name}
          textContentType="nickname"
          autoCapitalize="words"
          returnKeyType="done"
          editable={!busy && !localProfile.loading}
          onSubmitEditing={() => void submit()}
        />
      </SettingsGroup>
    </ProfileFormSheet>
  );
}

/** Edit profile's sheet while there is no form to show, closed by the same Cancel. */
function ProfileStateSheet({ children }: { children: ReactNode }) {
  return (
    <>
      <CancelToolbar onPress={() => router.back()} />
      <StateScreen>{children}</StateScreen>
    </>
  );
}

/** Edit profile's sheet: Cancel and Save in the bar, then the fields and any save error. */
function ProfileFormSheet({
  busy,
  locked = busy,
  error,
  canSave,
  onSave,
  children,
}: {
  busy: boolean;
  /** Whether a save in flight keeps the sheet open. */
  locked?: boolean;
  error?: string;
  canSave: boolean;
  onSave: () => void;
  children: ReactNode;
}) {
  return (
    <>
      <CancelToolbar disabled={locked} onPress={() => router.back()} />
      <CommitToolbar label="Save" busyLabel="Saving profile…" busy={busy} disabled={!canSave} onPress={onSave} />
      <SafeAreaScrollView
        style={{ flex: 1, backgroundColor: Gallery.groupedBackground }}
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ ...PanelLayout, paddingVertical: Spacing.content }}
      >
        {children}
        {error && (
          <Text accessibilityRole="alert" style={{ color: Gallery.destructive }}>
            {error}
          </Text>
        )}
      </SafeAreaScrollView>
    </>
  );
}
