import type { SocialSession } from "./use-social-session";

/** A signed-in account with a profile. Every call returns its own object, so a test may change it in place. */
export function readySession(patch: Partial<SocialSession> = {}): SocialSession {
  return {
    scope: "scope-a",
    key: "account-a",
    token: "token-a",
    profileId: "viewer" as never,
    status: "ready",
    offline: false,
    prefetch: { public: false, profile: false },
    error: undefined,
    refresh: jest.fn(),
    ...patch,
  };
}
