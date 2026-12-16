import { convexErrorCode } from "@/lib/network-error";

const conflictMessage =
  "Your wall changed on another device. Retry saving to keep your edits, or discard them to use the latest wall.";

export function wallSaveError(cause: unknown, unsaved: string) {
  return convexErrorCode(cause) === "conflict" ? conflictMessage : unsaved;
}

// The shown message is the conflict state, so the offer to discard can never disagree with it. A conflicted save has
// already re-read the latest wall, which discarding the draft reveals.
export const isWallConflict = (error: string | undefined) => error === conflictMessage;
