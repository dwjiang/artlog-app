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
import { profilePictureArgs, shownPicture, useProfilePictureDraft } from "@/lib/social/profile-picture";
import { matchesProfileText, profileTextArgs } from "@/lib/social/profile-text";
import type { PublicProfile } from "@/lib/social/types";
import { useSocialQuery } from "@/lib/social/use-social-query";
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
  const saveProfile = useAction(api.profilePhotos.save);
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
  const [recovered, setRecovered] = useState<PublicProfile>();
  // A lost create reply can leave a newer draft on screen. Compare it with what actually saved before retrying.
  const checking = !state.created && !recovered && state.phase === "failed" && !!session.profileId;
  const mine = useSocialQuery(api.profiles.mine, checking ? {} : "skip", session.key);
  if (checking && mine.data) {
    setRecovered(mine.data);
    setState({ created: false, phase: "idle" });
  }
  const busy = state.phase === "saving" || (checking && !mine.error);
  const editable = !busy && !state.created;
  const error = mine.error
    ? "Couldn’t load your profile."
    : !checking && state.phase === "failed"
      ? state.message
      : undefined;
  const shown = shownPicture(recovered ?? { avatar: localProfile.avatar }, picture);
  const check = useUsernameCheck(username, session.key);
  const usernameSaved = state.created || username === recovered?.username;
  const draft = { name: name.trim(), username, bio: bio.trim() };
  const unchanged = recovered && !picture && matchesProfileText(recovered, draft);
  const canSubmit = !!draft.name && (usernameSaved || canSubmitUsername(check));
  const submit = async () => {
    if (busy) return;
    if (checking) {
      mine.refresh();
      return;
    }
    if (!canSubmit) return;
    if (unchanged) {
      onCreated();
      return;
    }
    const owner = captureOwner();
    const current = () => owner.isOwnerCurrent() && mounted.current;
    let { created } = state;
    let step: "profile.photo.read" | "profile.create" | "profile.photo.save" | "profile.update" = "profile.photo.read";
    setState({ created, phase: "saving" });
    try {
      const pictureArgs = await profilePictureArgs(picture);
      if (!current()) return;
      if (recovered) {
        step = "profile.update";
        await saveProfile({ ...profileTextArgs(recovered, draft), ...pictureArgs });
      } else {
        if (!created) {
          step = "profile.create";
          const profile = await create({ ...draft, avatar: shown.avatar });
          if (!current()) return;
          if (!matchesProfileText(profile, draft)) {
            setRecovered(profile);
            setState({ created: false, phase: "idle" });
            return;
          }
          created = true;
          setState({ created, phase: "saving" });
        }
        if (pictureArgs.photo) {
          step = "profile.photo.save";
          await saveProfile({ name: draft.name, photo: pictureArgs.photo });
        }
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
            : (socialErrorMessage(cause)
              ?? (recovered
                ? "Your changes couldn’t be saved. Try again."
                : "Your profile could not be created. Your edits are kept. Try again.")),
      });
    }
  };
  return (
    <SafeAreaScrollView
      style={{ flex: 1, backgroundColor: Gallery.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: 20, gap: 20 }}
    >
      <View style={{ gap: 10 }}>
        <Text variant="pageTitle">{recovered ? "Your profile is ready." : "Create a public profile."}</Text>
        <Text style={{ color: Gallery.muted, fontSize: 15, lineHeight: 22 }}>
          {recovered
            ? `Your username is @${recovered.username}. Save your edits or continue with your current profile.`
            : introduction}
        </Text>
      </View>
      <View style={{ alignItems: "center", gap: 8 }}>
        <ProfileAvatar name={name || "You"} photoUrl={shown.photoUrl} avatar={shown.avatar} size={72} />
        <GalleryButton label="Change picture" disabled={!editable} onPress={() => setPicking(true)} />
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
      <ProfileField label="Name" value={name} onChangeText={setName} maxLength={LIMITS.name} editable={editable} />
      <UsernameField
        value={username}
        onChangeText={setUsername}
        check={check}
        hint={usernameSaved ? "Username saved" : undefined}
        editable={editable}
      />
      <BioField label="Bio (optional)" value={bio} onChangeText={setBio} editable={editable} />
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
          recovered && !unchanged ? (
            <GalleryButton label="Continue without changes" fullWidth disabled={busy} onPress={onCreated} />
          ) : (
            state.created
            && error && <GalleryButton label="Continue without photo" fullWidth disabled={busy} onPress={onCreated} />
          )
        }
      >
        <GalleryButton
          label={unchanged ? "Continue" : error ? "Try again" : recovered ? "Save changes" : "Create public profile"}
          variant="filled"
          fullWidth
          busy={busy}
          disabled={!checking && !canSubmit}
          onPress={() => {
            void submit();
          }}
        />
      </ActionStack>
    </SafeAreaScrollView>
  );
}
