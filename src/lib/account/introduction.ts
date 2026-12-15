import { useSegments } from "expo-router";
import { useEffect, useSyncExternalStore } from "react";

import { getSetting } from "@/db/repos/settings";
import { isJudgesDemo } from "@/lib/judges-demo";
import { reportError } from "@/lib/observability";

import { anonymousOwner, useLocalOwner } from "./owner-store";

export const WELCOME_SEEN_SETTING = "welcome-seen";

type Introduction = "checking" | "due" | "open" | "justEnded" | "over";

// One introduction per installation, shared by Home's welcome prompt and the venue gate so they cannot disagree.
// Erasing local data starts a new installation with the welcome unseen; a sign-in during the welcome switches the
// owner but must not end it early.
let introduction: { installation: string; status: Introduction } | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function currentIntroduction(): Introduction {
  // The judges' demo build skips the welcome and starts as a launch that has just finished it.
  if (isJudgesDemo()) return "justEnded";
  return introduction?.installation === anonymousOwner() ? introduction.status : "checking";
}

function advance(installation: string, from: Introduction, to: Introduction): void {
  if (anonymousOwner() !== installation || currentIntroduction() !== from) return;
  introduction = { installation, status: to };
  for (const listener of listeners) listener();
}

function loadIntroduction(): void {
  const installation = anonymousOwner();
  if (introduction?.installation === installation) return;
  introduction = { installation, status: "checking" };
  void getSetting(WELCOME_SEEN_SETTING)
    .then(
      (seen): Introduction => (seen === "true" ? "over" : "due"),
      (cause: unknown): Introduction => {
        reportError(cause, "account.introduction.load");
        return "over";
      },
    )
    .then((status) => advance(installation, "checking", status));
}

function useIntroductionStatus(): Introduction {
  // Erasing local data changes the owner along with the installation, whose flag must then be read.
  const owner = useLocalOwner();
  const status = useSyncExternalStore(subscribe, currentIntroduction, currentIntroduction);
  useEffect(() => {
    if (status === "checking") loadIntroduction();
  }, [status, owner]);
  return status;
}

/**
 * Where the first-launch introduction stands on this installation. It is `over` at once when onboarding was completed
 * on an earlier launch; otherwise it is `pending` until the welcome has opened and the stack is back on the tabs, so a
 * sign-in it hands off to counts, and `justEnded` for the rest of that launch.
 */
export function useIntroduction(): "pending" | "justEnded" | "over" {
  const status = useIntroductionStatus();
  const top = useSegments()[0];
  useEffect(() => {
    const installation = anonymousOwner();
    if (top === "welcome") advance(installation, "due", "open");
    if (top === "(tabs)") advance(installation, "open", "justEnded");
  }, [status, top]);
  return status === "justEnded" || status === "over" ? status : "pending";
}

/** Whether Home should open the welcome: this installation has not finished it, and it has not opened yet. */
export function useWelcomeDue(): boolean {
  return useIntroductionStatus() === "due";
}
