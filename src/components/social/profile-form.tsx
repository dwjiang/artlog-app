import { useAction } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";

import { ActionStack } from "@/components/action-stack";
import { GalleryButton } from "@/components/collection/gallery-button";
import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery } from "@/constants/theme";
import { useLocalProfile } from "@/lib/account/local-profile";
import { captureOwner, useOwnerIdentityGeneration } from "@/lib/account/owner-store";
import { reportError } from "@/lib/observability";
import { profilePhotoBytes } from "@/lib/social/profile-photo";
import { shownPicture, useProfilePictureDraft } from "@/lib/social/profile-picture";
import { useSafetyChecks } from "@/lib/social/safety-checks";
import { useSocialSession } from "@/lib/social/use-social-session";
import { canSubmitUsername, useUsernameCheck } from "@/lib/social/use-username-check";
import { LIMITS } from "@/shared/journal/limits";
import { socialErrorMessage } from "@/shared/social/errors";

import { api } from "../../../convex/_generated/api";
import { ProfileAvatar } from "./profile-avatar";
import { BioField, ProfileField, UsernameField } from "./profile-fields";
import { ProfilePicturePicker } from "./profile-picture-picker";

// `created` outlives a failed photo upload, so a retry only uploads the photo.
type Submit = { created: boolean } & ({ phase: "idle" | "saving" } | { phase: "failed"; message: string });

type ProfileFormProps = { onCreated: () => void; introduction: string };

export function ProfileForm(props: ProfileFormProps) {
  // The draft and its submit belong to one account, so a switch starts the form over.
  const identity = useOwnerIdentityGeneration();
  return <ProfileFormFields key={identity} {...props} />;
}

function ProfileFormFields({ onCreated, introduction }: ProfileFormProps) {
  const create = useAction(api.profiles.create);
  const savePhoto = useAction(api.profilePhotos.save);
  const localProfile = useLocalProfile();
  const { picture, choose } = useProfilePictureDraft();
  const [picking, setPicking] = useState(false);
  const [state, setState] = useState<Submit>({ created: false, phase: "idle" });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const session = useSocialSession();
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [bio, setBio] = useState("");
  const checks = useSafetyChecks(session);
  const bioArgs = checks.enabled ? { bio: bio.trim() } : {};
  const busy = state.phase === "saving";
  // A create can commit even when its reply is lost. Its username then reads as taken, so once the account shows the
  // profile, its create error no longer applies and a retry skips creating it.
  const recovered = !state.created && state.phase === "failed" && session.profileId !== undefined;
  const profileCreated = state.created || recovered;
  const error = state.phase === "failed" && !recovered ? state.message : undefined;
  const shown = shownPicture({ avatar: localProfile.avatar }, picture);
  const check = useUsernameCheck(username, session.key);
  const usernameBlocked = !canSubmitUsername(check);
  const submit = async () => {
    if (busy || !name.trim() || (!profileCreated && usernameBlocked)) return;
    const owner = captureOwner();
    const current = () => owner.isOwnerCurrent() && mounted.current;
    let created = profileCreated;
    let step: "profile.photo.read" | "profile.create" | "profile.photo.save" = "profile.photo.read";
    setState({ created, phase: "saving" });
    try {
      const bytes = picture?.kind === "photo" ? await profilePhotoBytes(picture.uri) : undefined;
      if (!current()) return;
      if (!created) {
        step = "profile.create";
        await create({
          name: name.trim(),
          username,
          ...bioArgs,
          avatar: shown.avatar,
        });
        created = true;
        if (!current()) return;
        setState({ created, phase: "saving" });
      }
      if (bytes) {
        step = "profile.photo.save";
        await savePhoto({ name: name.trim(), ...bioArgs, photo: bytes });
      }
      if (!current()) return;
      setState({ created, phase: "idle" });
      onCreated();
    } catch (cause) {
      reportError(cause, step);
      if (!current()) return;
      setState({
        created,
        phase: "failed",
        message: created
          ? "Your profile is ready, but the photo could not upload. Retry or continue without it."
          : step === "profile.photo.read"
            ? "Your photo couldn’t be read. Choose another picture and try again."
            : (socialErrorMessage(cause) ?? "Your profile could not be created. Your edits are kept. Try again."),
      });
    }
  };
  return (
    <SafeAreaScrollView
      style={{ flex: 1, backgroundColor: Gallery.paper }}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: 20, gap: 20 }}
    >
      <View style={{ gap: 10 }}>
        <Text variant="pageTitle">Create a public profile.</Text>
        <Text style={{ color: Gallery.muted, fontSize: 15, lineHeight: 22 }}>{introduction}</Text>
      </View>
      <View style={{ alignItems: "center", gap: 8 }}>
        <ProfileAvatar name={name || "You"} photoUrl={shown.photoUrl} avatar={shown.avatar} size={72} />
        <GalleryButton label="Change picture" disabled={busy || profileCreated} onPress={() => setPicking(true)} />
      </View>
      <ProfilePicturePicker
        visible={picking}
        name={name || "You"}
        shown={shown}
        onCancel={() => setPicking(false)}
        onSave={(next) => {
          choose(next);
          setPicking(false);
        }}
      />
      <ProfileField
        label="Name"
        value={name}
        onChangeText={setName}
        maxLength={LIMITS.name}
        editable={!busy && !profileCreated}
      />
      <UsernameField
        value={username}
        onChangeText={setUsername}
        check={check}
        hint={profileCreated ? "Username saved" : undefined}
        editable={!busy && !profileCreated}
      />
      <BioField
        label="Bio (optional)"
        value={bio}
        onChangeText={setBio}
        editable={!busy && !profileCreated}
        checks={checks}
      />
      <Text style={{ fontSize: 13, lineHeight: 18, color: Gallery.muted }}>
        Your name, picture and bio appear on your public profile. Visits and private notes are separate.
      </Text>
      {error && (
        <Text accessibilityRole="alert" style={{ color: Gallery.destructive }}>
          {error}
        </Text>
      )}
      <ActionStack
        textActions={
          profileCreated
          && error && <GalleryButton label="Continue without photo" fullWidth disabled={busy} onPress={onCreated} />
        }
      >
        <GalleryButton
          label={error ? "Try again" : "Create public profile"}
          variant="filled"
          fullWidth
          busy={busy}
          disabled={!name.trim() || (!profileCreated && usernameBlocked)}
          onPress={() => {
            void submit();
          }}
        />
      </ActionStack>
    </SafeAreaScrollView>
  );
}
