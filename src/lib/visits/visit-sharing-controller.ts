import { ConvexError } from "convex/values";

import { convexErrorCode } from "@/lib/network-error";
import { addBreadcrumb, reportError } from "@/lib/observability";
import type { RequestContext } from "@/lib/wall/wall-transport";
import { LIMITS } from "@/shared/journal/limits";
import { socialErrorMessage } from "@/shared/social/errors";
import { randomWallStyle } from "@/shared/wall/defaults";

import type { ShareSelection, ShareState, VisitSharingTransport } from "./visit-sharing-transport";

type Session = {
  owner: string;
  scope?: string;
  token: string | null;
  isCurrent: () => boolean;
};
type State = {
  acknowledged: ShareState | null;
  draft: ShareSelection | null;
  busy: boolean;
  error?: string;
  profileRequired: boolean;
  conflict: boolean;
};
/**
 * `failed`: the server holds no new post. `unconfirmed`: the post was sent, but its answer was lost, cut off, or came
 * after this session ended, so the server may hold it.
 */
export type PublishOutcome = "published" | "failed" | "unconfirmed";
type Failure = Pick<State, "error" | "profileRequired" | "conflict">;
// Every settled request replaces all three fields together, so a conflict or profile prompt never outlives the request
// that raised it. A retry hides only the error and conflict while it runs: the profile prompt decides whether the share
// screen shows the profile form, which must stay mounted through a background reload.
const noFailure: Failure = { error: undefined, profileRequired: false, conflict: false };
function failureOf(cause: unknown): Failure {
  const code = convexErrorCode(cause);
  return {
    error:
      code === "conflict"
        ? "This share changed on another device. Your selection is kept. Post again to replace it."
        : (socialErrorMessage(cause)
          ?? "The request did not finish. Your draft is kept. Check your connection and try again."),
    profileRequired: code === "profile_required",
    conflict: code === "conflict",
  };
}
const empty = (): State => ({
  acknowledged: null,
  draft: null,
  busy: false,
  ...noFailure,
});

export function createVisitSharingController({
  visitLocalId,
  saveLocalIds,
  transport,
  capture,
  subscribeOwner,
  flush,
  photoSelections = () => [],
  initialAudience,
}: {
  visitLocalId: string;
  saveLocalIds: () => string[];
  photoSelections?: () => NonNullable<ShareSelection["photoSelections"]>;
  initialAudience?: ShareSelection["audience"];
  transport: VisitSharingTransport;
  capture: () => Session;
  subscribeOwner: (listener: () => void) => () => void;
  flush: () => Promise<void>;
}) {
  let state = empty();
  let active: { operation: "load" | "publish"; request: AbortController } | undefined;
  let unsubscribe: (() => void) | undefined;
  let disposed = false;
  const listeners = new Set<() => void>();
  const emit = (patch: Partial<State>) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };
  function reset() {
    active?.request.abort();
    active = undefined;
    state = empty();
    listeners.forEach((listener) => listener());
  }
  async function run(
    operation: "load" | "publish",
    work: (context: RequestContext, current: () => boolean) => Promise<void>,
  ): Promise<boolean> {
    if (disposed) return false;
    // A load replaces a load in flight, so it sees what was saved after that one started; nothing replaces a publish.
    if (active && (operation !== "load" || active.operation !== "load")) return false;
    const session = capture();
    if (!session.owner.startsWith("account:") || !session.token || !session.scope) {
      emit({
        ...noFailure,
        error: "Sign in and wait for your journal to sync before sharing.",
      });
      return false;
    }
    active?.request.abort();
    const request = new AbortController();
    active = { operation, request };
    const current = () => !disposed && active?.request === request && !request.signal.aborted && session.isCurrent();
    const context = { token: session.token, signal: request.signal };
    const cancelled = new Promise<never>((_, reject) => {
      request.signal.addEventListener("abort", () => reject(new Error("Sharing request cancelled or timed out")), {
        once: true,
      });
    });
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      request.abort();
    }, 30_000);
    addBreadcrumb(`visit.sharing.${operation}.started`);
    emit({ busy: true, error: undefined, conflict: false });
    const started = Date.now();
    // One timer covers the photo upload and the request, so the step says which one ran out of time.
    let step = "flush";
    try {
      await Promise.race([flush(), cancelled]);
      if (!current()) return false;
      step = "request";
      await Promise.race([work(context, current), cancelled]);
      if (current()) addBreadcrumb(`visit.sharing.${operation}.completed`);
      return current();
    } catch (cause) {
      if (!disposed && active?.request === request && session.isCurrent()) {
        reportError(timedOut ? new Error("Visit sharing timed out") : cause, `visit.sharing.${operation}`, {
          data: {
            step,
            timed_out: timedOut,
            elapsed_ms: Math.min(60_000, Date.now() - started),
            save_count: saveLocalIds().length,
          },
        });
        emit(failureOf(cause));
      }
      return false;
    } finally {
      clearTimeout(timeout);
      if (active?.request === request) {
        active = undefined;
        if (!disposed && session.isCurrent()) emit({ busy: false });
      }
    }
  }
  function accept(acknowledged: ShareState, preserveDraft = true) {
    const available = new Set(saveLocalIds());
    const previous = preserveDraft ? state.draft : null;
    const draft = previous
      ? {
          ...previous,
          saveLocalIds: previous.saveLocalIds.filter((id) => available.has(id)),
          revision: acknowledged.revision,
        }
      : {
          visitLocalId,
          audience: state.acknowledged ? acknowledged.audience : (initialAudience ?? acknowledged.audience),
          revision: acknowledged.revision,
          saveLocalIds: (acknowledged.postId
            ? acknowledged.saveLocalIds.filter((id) => available.has(id))
            : [...available]
          ).slice(0, LIMITS.selectedSaves),
          photoSelections: acknowledged.postId
            ? (acknowledged.photoSelections ?? [])
            : photoSelections().filter((row) =>
                [...available].slice(0, LIMITS.selectedSaves).includes(row.saveLocalId),
              ),
          ...(acknowledged.color ? { color: acknowledged.color, pattern: acknowledged.pattern } : randomWallStyle()),
          companionIds: acknowledged.companions.map((person) => person.profileId),
        };
    draft.photoSelections = draft.photoSelections?.filter((row) => draft.saveLocalIds.includes(row.saveLocalId));
    emit({
      acknowledged,
      draft: { ...draft, reflection: acknowledged.reflection },
      ...noFailure,
    });
  }
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => state,
    connect() {
      disposed = false;
      unsubscribe ??= subscribeOwner(reset);
    },
    dispose() {
      disposed = true;
      active?.request.abort();
      active = undefined;
      unsubscribe?.();
      unsubscribe = undefined;
      state = empty();
    },
    load: () =>
      run("load", async (context, current) => {
        const result = await transport.getState({ visitLocalId }, context);
        if (current()) accept(result);
      }),
    /** Returns false when the patch was refused: no draft yet, a request in flight, or a selection out of bounds. */
    edit(
      patch: Partial<
        Pick<ShareSelection, "audience" | "saveLocalIds" | "photoSelections" | "color" | "pattern" | "companionIds">
      >,
    ): boolean {
      if (!state.draft || state.busy || disposed) return false;
      const available = new Set(saveLocalIds());
      const selected = patch.saveLocalIds;
      if (
        (selected
          && (selected.length > LIMITS.selectedSaves
            || new Set(selected).size !== selected.length
            || selected.some((id) => !available.has(id))))
        || (patch.companionIds?.length ?? 0) > LIMITS.companions
      ) {
        return false;
      }
      const draft = { ...state.draft, ...patch };
      if (selected) {
        for (const id of selected) {
          if (!state.draft.saveLocalIds.includes(id) && !draft.photoSelections?.some((row) => row.saveLocalId === id)) {
            const defaults = photoSelections().find((row) => row.saveLocalId === id);
            if (defaults) {
              draft.photoSelections = [...(draft.photoSelections ?? []), defaults];
            }
          }
        }
      }
      draft.photoSelections = draft.photoSelections?.filter((row) => draft.saveLocalIds.includes(row.saveLocalId));
      emit({ draft });
      return true;
    },
    /** `withoutReflection` posts the visit while its notes stay private. */
    publish: async ({ withoutReflection = false }: { withoutReflection?: boolean } = {}): Promise<PublishOutcome> => {
      if (!state.draft || state.acknowledged?.removed) return "failed";
      let request = "unsent" as "unsent" | "sent" | "refused";
      const published = await run("publish", async (context, current) => {
        // Posting reads the saved visit first, so notes edited on the share screen are published as they synced.
        const fresh = await transport.getState({ visitLocalId }, context);
        if (!current()) return;
        accept(fresh);
        if (fresh.removed) throw new ConvexError({ code: "not_found" });
        request = "sent";
        const result = await transport
          .publish(withoutReflection ? { ...state.draft!, withoutReflection } : state.draft!, context)
          .catch((cause: unknown) => {
            // Only a ConvexError is the server's answer; any other failure can follow a post it saved.
            if (cause instanceof ConvexError) request = "refused";
            throw cause;
          });
        if (current()) accept(result, false);
      });
      if (published) return "published";
      return request === "sent" ? "unconfirmed" : "failed";
    },
  };
}
