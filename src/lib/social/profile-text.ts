import type { PublicProfile } from "./types";

type ProfileText = Pick<PublicProfile, "name" | "username" | "bio">;

export function matchesProfileText(saved: ProfileText, draft: ProfileText) {
  return saved.name === draft.name && saved.username === draft.username && (saved.bio ?? "") === (draft.bio ?? "");
}

// Omit unchanged optional fields so saving a draft doesn't undo edits from another device.
export function profileTextArgs(saved: ProfileText, draft: ProfileText) {
  const bio = draft.bio?.trim() ?? "";
  return {
    name: draft.name.trim(),
    ...(bio !== (saved.bio ?? "") ? { bio } : {}),
    ...(draft.username !== saved.username ? { username: draft.username } : {}),
  };
}
