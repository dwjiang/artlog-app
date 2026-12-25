import { useRef, useState } from "react";

import { captureOwner, useOwnerIdentityGeneration } from "@/lib/account/owner-store";
import { reportError } from "@/lib/observability";
import { showErrorToast, showToast } from "@/lib/ui/toast";
import { socialErrorMessage } from "@/shared/social/errors";

import { api } from "../../../convex/_generated/api";
import { relationshipClient } from "./relationship-client";
import type { Suggestion } from "./types";
import { useSocialQuery } from "./use-social-query";
import type { SocialSession } from "./use-social-session";

/** Every status keeps the person out of the list; a failed restore returns to `dismissed`, a failed dismiss drops out. */
type HiddenSuggestion = "dismissing" | "dismissed" | "restoring";

// Suggestions sit above Home's Friends feed only until there are enough friends for the feed to carry the screen.
const FEW_FRIENDS = 5;

/**
 * People to suggest; a hidden person leaves the list before the server confirms. Finding them reads the viewer's journal,
 * again after each save, so someone who has enough friends gets no one, and stays `loading`, until they are `needed`.
 */
export function useSuggestions(session: SocialSession, { needed = true } = {}) {
  const few = useSocialQuery(
    api.suggestions.list,
    session.status === "ready" && !session.offline ? { fewerThan: FEW_FRIENDS } : "skip",
    session.key,
  );
  const withheld = few.data !== undefined && few.data.friendCount >= FEW_FRIENDS;
  // A server older than this build refuses `fewerThan`; it still answers in full.
  const all = useSocialQuery(api.suggestions.list, few.error || (withheld && needed) ? {} : "skip", session.key);
  const query = few.error || withheld ? all : few;
  // Making the fifth friend empties the short answer; its last people stay until the full answer replaces them.
  const [kept, setKept] = useState<{ key: string; people: Suggestion[] }>();
  const listed = withheld ? undefined : few.data?.people;
  const keeping = withheld && all.loading && kept?.key === session.key;
  if (!keeping && kept?.people !== listed) setKept(listed && { key: session.key, people: listed });
  // Hides are scoped to the owner, not `session.key`, and writes are never aborted: after a network change or a closed
  // screen each still ends in its confirmation or retry toast. Only a new owner drops them unanswered.
  const identity = useOwnerIdentityGeneration();
  const [hidden, setHidden] = useState<{ identity: number; byId: ReadonlyMap<string, HiddenSuggestion> }>({
    identity,
    byId: new Map(),
  });
  const currentHidden = hidden.identity === identity ? hidden : { identity, byId: new Map<string, HiddenSuggestion>() };
  if (hidden.identity !== identity) setHidden(currentHidden);
  // Handlers can run from an earlier render, so the one-write-per-person guard can't read state.
  const writing = useRef(new Set<string>());

  const change = async (person: Suggestion, action: "dismiss" | "restore", owner = captureOwner()) => {
    const { profileId } = person.profile;
    const write = `${identity}:${profileId}`;
    const { token, scope } = session;
    if (session.status !== "ready" || !token || !scope) return;
    if (!owner.isOwnerCurrent() || writing.current.has(write)) return;
    writing.current.add(write);
    const settle = (status?: HiddenSuggestion) =>
      setHidden((previous) => {
        if (previous.identity !== identity) return previous;
        const byId = new Map(previous.byId);
        if (status) byId.set(profileId, status);
        else byId.delete(profileId);
        return { identity, byId };
      });
    settle(action === "dismiss" ? "dismissing" : "restoring");
    try {
      // Bind each write and its Undo/Retry to the initiating account, including after a reconnect.
      await relationshipClient(token).mutation(api.suggestions[action], { profileId, scope }, { skipQueue: true });
      if (!owner.isOwnerCurrent()) return;
      if (action === "restore") {
        settle();
      } else {
        settle("dismissed");
        showToast("Suggestion hidden.", { label: "Undo", onPress: () => void change(person, "restore", owner) });
      }
    } catch (cause) {
      if (!owner.isOwnerCurrent()) return;
      reportError(cause, `suggestions.${action}`);
      settle(action === "dismiss" ? undefined : "dismissed");
      showErrorToast(
        socialErrorMessage(cause)
          ?? (action === "dismiss" ? "Couldn’t hide this suggestion." : "Couldn’t restore this suggestion."),
        () => void change(person, action, owner),
      );
    } finally {
      writing.current.delete(write);
    }
  };
  const hiddenProfileIds = [...currentHidden.byId.keys()];
  return {
    people: (keeping ? kept.people : (query.data?.people ?? [])).filter(
      (person) => !currentHidden.byId.has(person.profile.profileId),
    ),
    hiddenProfileIds,
    fewFriends: query.data !== undefined && query.data.friendCount < FEW_FRIENDS,
    loading: query.loading || (withheld && !needed),
    error: query.error,
    refresh: query.refresh,
    dismiss: (person: Suggestion) => void change(person, "dismiss"),
  };
}
