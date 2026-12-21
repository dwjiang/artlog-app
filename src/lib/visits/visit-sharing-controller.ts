import { ConvexError } from "convex/values";

import { upsertFromRemote } from "@/db/repos/saved-works";
import { upsertVisitsFromRemote } from "@/db/repos/visits";
import { requestCollectionSync } from "@/lib/account/sync-events";
import { removeUnreferencedPhotos } from "@/lib/files/unreferenced-photos";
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
/** Choices made for an artwork leave the draft with it, as the server accepts them only for the artworks it shares. */
function keepSelected(draft: ShareSelection): ShareSelection {
  const shared = (row: { saveLocalId: string }) => draft.saveLocalIds.includes(row.saveLocalId);
  return { ...draft, photoSelections: draft.photoSelections?.filter(shared), frames: draft.frames?.filter(shared) };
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
  flush: (cropSaveLocalIds: string[]) => Promise<void>;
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
    cropSaveLocalIds: string[],
    work: (context: RequestContext, current: () => boolean, owner: string) => Promise<void | false>,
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
      await Promise.race([flush(cropSaveLocalIds), cancelled]);
      if (!current()) return false;
      step = "request";
      if ((await Promise.race([work(context, current, session.owner), cancelled])) === false) return false;
      if (current()) addBreadcrumb(`visit.sharing.${operation}.completed`);
      return current();
    } catch (cause) {
      if (!disposed && active?.request === request && session.isCurrent()) {
        if (
          cause instanceof ConvexError
          && cause.data?.code === "conflict"
          && (cause.data.reason === "crop_changed" || cause.data.reason === "frame_changed")
          && state.draft
        ) {
          const frames = state.draft.frames?.filter((row) => row.saveLocalId !== cause.data.saveLocalId);
          emit({
            ...noFailure,
            draft: { ...state.draft, frames },
            error:
              cause.data.reason === "frame_changed"
                ? "An artwork’s frame changed on another device. Review its new frame before posting again."
                : "An artwork photo changed. Its frame choice was reset. Review your photos before posting again.",
          });
          requestCollectionSync();
          return false;
        }
        if (convexErrorCode(cause) === "batch_too_large") {
          emit({
            ...noFailure,
            error: "This update is too large. Choose fewer artworks or change fewer frames at once.",
          });
          return false;
        }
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
    emit({
      acknowledged,
      ...noFailure,
      draft: keepSelected({
        ...draft,
        reflection: acknowledged.reflection,
        withoutReflection: staleNote || withoutReflection,
      }),
      error: staleNote
        ? "The note or its sharing setting changed. Turn on “Include visit note” to review it again."
        : undefined,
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
      active?.request.abort();
      active = undefined;
      unsubscribe?.();
      unsubscribe = undefined;
      state = empty();
    },
    load: () =>
      run("load", [], async (context, current) => {
        const result = await transport.getState({ visitLocalId }, context);
        if (current()) accept(result);
      }),
    /** Returns false when the patch was refused: no draft yet, a request in flight, or a selection out of bounds. */
    edit(
      patch: Partial<
        Pick<
          ShareSelection,
          | "audience"
          | "saveLocalIds"
          | "photoSelections"
          | "color"
          | "pattern"
          | "frames"
          | "companionIds"
          | "withoutReflection"
        >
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
      emit({ draft: keepSelected(draft), ...(patch.withoutReflection === false ? { error: undefined } : {}) });
      return true;
    },
    publish: async (reviewedReflection?: string, cropSaveLocalIds: string[] = []): Promise<PublishOutcome> => {
      if (!state.draft || !state.acknowledged || state.acknowledged.removed) return "failed";
      const expectedAudience = state.acknowledged.audience;
      const draft = { ...state.draft, reflection: reviewedReflection ?? state.draft.reflection };
      let request = "unsent" as "unsent" | "sent" | "refused";
      const published = await run("publish", cropSaveLocalIds, async (context, current, owner) => {
        const fresh = await transport.getState({ visitLocalId }, context);
        if (!current()) return;
        const staleNote = accept(fresh, draft);
        if (fresh.removed) throw new ConvexError({ code: "not_found" });
        if (staleNote) return false;
        if (fresh.audience !== expectedAudience) throw new ConvexError({ code: "conflict" });
        request = "sent";
        // A detail photo can replace the framed crop without removing the artwork from the post.
        const frames = state.draft!.frames?.filter(({ saveLocalId }) => cropSaveLocalIds.includes(saveLocalId));
        const result = await transport
          .publish({ ...state.draft!, frames, expectedAudience }, context)
          .catch((cause: unknown) => {
            // Only a ConvexError is the server's answer; any other failure can follow a post it saved.
            if (cause instanceof ConvexError) request = "refused";
            throw cause;
          });
        if (!current()) return;
        accept(result, null);
        // Publishing already succeeded. A failed local write can be recovered by the next journal pull.
        if (result.updatedVisit) {
          await upsertVisitsFromRemote([result.updatedVisit], owner).catch((cause: unknown) => {
            reportError(cause, "visit.publish.visibility");
            requestCollectionSync();
          });
        }
        if (result.updatedSaves) {
          await upsertFromRemote(result.updatedSaves, owner)
            .then(removeUnreferencedPhotos)
            .catch((cause: unknown) => {
              reportError(cause, "visit.publish.frames");
              requestCollectionSync();
            });
        }
      });
      if (published) return "published";
      return request === "sent" ? "unconfirmed" : "failed";
    },
  };
}
