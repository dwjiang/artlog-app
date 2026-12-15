export type SocialStatus = "offline" | "error" | "loading" | "signed-out" | "profile-required" | "ready";

/** Settled on a viewer who can read but must sign in or create a profile before acting. */
export const needsToJoin = (status: SocialStatus): status is "signed-out" | "profile-required" =>
  status === "signed-out" || status === "profile-required";

/** Settled on a viewer, with or without a profile, so public posts can load. */
export const canReadPublic = (status: SocialStatus): status is "ready" | "signed-out" | "profile-required" =>
  status === "ready" || needsToJoin(status);
