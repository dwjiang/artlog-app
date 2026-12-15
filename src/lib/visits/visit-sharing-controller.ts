import { ConvexError } from "convex/values";

import { upsertVisitsFromRemote } from "@/db/repos/visits";
import { requestCollectionSync } from "@/lib/account/sync-events";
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
const empty = (): State => ({
  acknowledged: null,
  draft: null,
  busy: false,
  profileRequired: false,
  conflict: false,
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
  let abort: AbortController | undefined;
  let unsubscribe: (() => void) | undefined;
  let disposed = false;
  const listeners = new Set<() => void>();
  const emit = (patch: Partial<State>) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };
  function reset() {
    abort?.abort();
    abort = undefined;
    state = empty();
    listeners.forEach((listener) => listener());
  }
  async function run(
    operation: "load" | "publish",
    work: (context: RequestContext, current: () => boolean, owner: string) => Promise<void | false>,
  ): Promise<boolean> {
    if (state.busy || disposed) return false;
    const session = capture();
    if (!session.owner.startsWith("account:") || !session.token || !session.scope) {
      emit({
        error: "Sign in and wait for your journal to sync before sharing.",
      });
      return false;
    }
    const request = new AbortController();
    abort = request;
    const current = () => !disposed && abort === request && !request.signal.aborted && session.isCurrent();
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
    emit({ busy: true, error: undefined });
    const started = Date.now();
    // One timer covers the photo upload and the request, so the step says which one ran out of time.
    let step = "flush";
    try {
      await Promise.race([flush(), cancelled]);
      if (!current()) return false;
      step = "request";
      if ((await Promise.race([work(context, current, session.owner), cancelled])) === false) return false;
      if (current()) addBreadcrumb(`visit.sharing.${operation}.completed`);
      return current();
    } catch (cause) {
      if (!disposed && abort === request && session.isCurrent()) {
        reportError(timedOut ? new Error("Visit sharing timed out") : cause, `visit.sharing.${operation}`, {
          data: {
            step,
            timed_out: timedOut,
            elapsed_ms: Math.min(60_000, Date.now() - started),
            save_count: saveLocalIds().length,
          },
        });
        const conflict = convexErrorCode(cause) === "conflict";
        emit({
          profileRequired: convexErrorCode(cause) === "profile_required",
          error: conflict
            ? "This share changed on another device. Your selection is kept. Post again to replace it."
            : (socialErrorMessage(cause)
              ?? "The request did not finish. Your draft is kept. Check your connection and try again."),
          ...(conflict ? { conflict: true } : {}),
        });
      }
      return false;
    } finally {
      clearTimeout(timeout);
      if (!disposed && abort === request && session.isCurrent()) {
        emit({ busy: false });
      }
    }
  }
  function accept(acknowledged: ShareState, previous = state.draft) {
    const available = new Set(saveLocalIds());
    // An opt-in covers only the note the author reviewed and the exclusion they chose to override.
    const newerExclusion = acknowledged.withoutReflection && previous?.revision !== acknowledged.revision;
    const staleNote =
      previous !== null
      && !previous.withoutReflection
      && (previous.reflection.trim() !== acknowledged.reflection.trim()
        || (previous.withoutReflection === false && newerExclusion));
    const withoutReflection = previous?.withoutReflection ?? (acknowledged.withoutReflection || undefined);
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
      draft: {
        ...draft,
        reflection: acknowledged.reflection,
        withoutReflection: staleNote || withoutReflection,
      },
      error: staleNote
        ? "The note or its sharing setting changed. Turn on “Include visit note” to review it again."
        : undefined,
      profileRequired: false,
      conflict: false,
    });
    return staleNote;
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
      abort?.abort();
      unsubscribe?.();
      unsubscribe = undefined;
      state = empty();
    },
    load: () =>
      run("load", async (context, current) => {
        const result = await transport.getState({ visitLocalId }, context);
        if (current()) accept(result);
      }),
    edit(
      patch: Partial<
        Pick<
          ShareSelection,
          "audience" | "saveLocalIds" | "photoSelections" | "color" | "pattern" | "companionIds" | "withoutReflection"
        >
      >,
    ) {
      if (!state.draft || state.busy || disposed) return;
      const available = new Set(saveLocalIds());
      const selected = patch.saveLocalIds;
      if (
        (selected
          && (selected.length > LIMITS.selectedSaves
            || new Set(selected).size !== selected.length
            || selected.some((id) => !available.has(id))))
        || (patch.companionIds?.length ?? 0) > LIMITS.companions
      ) {
        return;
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
      emit({ draft, ...(patch.withoutReflection === false ? { error: undefined } : {}) });
    },
    publish: (reviewedReflection?: string) => {
      if (!state.draft || !state.acknowledged || state.acknowledged.removed) return Promise.resolve(false);
      const expectedAudience = state.acknowledged.audience;
      const draft = { ...state.draft, reflection: reviewedReflection ?? state.draft.reflection };
      return run("publish", async (context, current, owner) => {
        const fresh = await transport.getState({ visitLocalId }, context);
        if (!current()) return;
        const staleNote = accept(fresh, draft);
        if (fresh.removed) throw new ConvexError({ code: "not_found" });
        if (staleNote) return false;
        if (fresh.audience !== expectedAudience) throw new ConvexError({ code: "conflict" });
        const result = await transport.publish({ ...state.draft!, expectedAudience }, context);
        if (!current()) return;
        accept(result, null);
        if (result.updatedVisit) {
          // Publishing already succeeded. A failed local write can be recovered by the next journal pull.
          await upsertVisitsFromRemote([result.updatedVisit], owner).catch((cause: unknown) => {
            reportError(cause, "visit.publish.visibility");
            requestCollectionSync();
          });
        }
      });
    },
  };
}
