import { tagFailure } from "@/lib/failure-step";
import { convexErrorCode } from "@/lib/network-error";

import type { LayoutInput, OwnerWall, WallTransport } from "./wall-transport";

type LayoutDraft = Omit<LayoutInput, "scope" | "revision">;
export type WallState<Wall> = {
  acknowledged: Wall | null;
  layoutDraft: LayoutDraft | null;
  pending: boolean;
  /** Another screen's save of this wall is under way. */
  savingElsewhere?: boolean;
};
type State = WallState<OwnerWall>;
type Session = {
  owner: string;
  scope?: string;
  token: string | null;
  isCurrent: () => boolean;
};
type Dependencies = {
  transport: WallTransport;
  capture: () => Session;
  online: () => Promise<boolean>;
  subscribeOwner: (listener: () => void) => () => void;
};
type Peer = { saving: () => boolean; follow: (saved?: OwnerWall) => void };
// An account has one wall, but each screen keeps its own copy, and a save can outlive its screen. The other copies take
// the wall it returns, and their screens hold edits until then, since one based on the older wall would conflict.
const peers = new Set<Peer>();
function announce(saved?: OwnerWall) {
  for (const peer of peers) peer.follow(saved);
}
const empty = (): State => ({
  acknowledged: null,
  layoutDraft: null,
  pending: false,
});

/** Every return to a screen reads the wall again. Keeping the wall it already shows, when nothing changed, redraws nothing. */
export function sameWall(read: unknown, shown: unknown) {
  return JSON.stringify(read) === JSON.stringify(shown);
}

export function createWallRepository(deps: Dependencies) {
  let state = empty();
  let disposed = false;
  let generation = 0;
  let reading = 0;
  let layoutRevision: number | null = null;
  const requests = new Set<AbortController>();
  const listeners = new Set<() => void>();
  function update(patch: Partial<State>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }
  function clear() {
    generation++;
    reading++;
    for (const controller of requests) controller.abort();
    requests.clear();
    layoutRevision = null;
    state = empty();
    for (const listener of listeners) listener();
  }
  const self: Peer = {
    saving: () => state.pending,
    follow: (saved) => {
      const savingElsewhere = [...peers].some((peer) => peer !== self && peer.saving());
      const newer =
        saved && saved.scope === deps.capture().scope && saved.revision > (state.acknowledged?.revision ?? -1);
      if (newer) {
        reading++;
        update({ acknowledged: saved, savingElsewhere });
      } else if (savingElsewhere !== !!state.savingElsewhere) {
        update({ savingElsewhere });
      }
    },
  };
  let unsubscribe: (() => void) | undefined;
  function join() {
    peers.add(self);
    unsubscribe ??= deps.subscribeOwner(clear);
  }
  function leave() {
    peers.delete(self);
    unsubscribe?.();
    unsubscribe = undefined;
  }
  function request() {
    const session = deps.capture();
    const version = generation;
    const controller = new AbortController();
    if (!session.scope || !session.token || !session.owner.startsWith("account:")) {
      throw new Error("Wall account is not ready");
    }
    requests.add(controller);
    function check() {
      if (version !== generation || !session.isCurrent() || controller.signal.aborted) {
        throw new Error("Wall request cancelled");
      }
    }
    return {
      scope: session.scope,
      context: { token: session.token, signal: controller.signal },
      check,
      ready: async () => {
        if (!(await deps.online())) {
          throw new Error("Connect to publish your wall");
        }
        check();
      },
      finish: () => requests.delete(controller),
    };
  }
  async function refresh() {
    if (state.pending) throw new Error("A wall update is in progress");
    const current = request();
    const read = ++reading;
    try {
      await current.ready();
      const acknowledged = await deps.transport.getMine(current.context);
      current.check();
      if (acknowledged.scope !== current.scope) {
        throw new Error("Wall account changed");
      }
      if (read === reading && !sameWall(acknowledged, state.acknowledged)) update({ acknowledged });
    } catch (error) {
      current.check();
      throw error;
    } finally {
      current.finish();
    }
  }
  async function publishLayout() {
    if (state.pending) throw new Error("A wall update is in progress");
    const { acknowledged, layoutDraft } = state;
    if (!acknowledged) throw new Error("Refresh your wall first");
    if (!layoutDraft) return;
    const current = request();
    if (acknowledged.scope !== current.scope) {
      current.finish();
      throw new Error("Refresh your wall first");
    }
    // A retry can come from a toast after the screen has closed.
    join();
    reading++;
    update({ pending: true });
    announce();
    try {
      await current.ready();
      const result = await deps.transport.setLayout(
        {
          ...layoutDraft,
          scope: current.scope,
          revision: layoutRevision ?? acknowledged.revision,
        },
        current.context,
      );
      current.check();
      if (result.scope !== current.scope) {
        throw new Error("Wall account changed");
      }
      layoutRevision = result.revision;
      update({
        acknowledged: result,
        ...(state.layoutDraft === layoutDraft ? { layoutDraft: null } : {}),
      });
      announce(result);
    } catch (error) {
      current.check();
      // The stale wall stays acknowledged until the fresh one arrives, so a draft is never left without a wall to edit
      // or retry against; a retry after a failed refetch just conflicts and refetches again.
      if (convexErrorCode(error) === "conflict") {
        const fresh = await deps.transport.getMine(current.context).catch((refreshError: unknown) => {
          tagFailure(refreshError, { step: "conflict_refresh" });
          throw refreshError;
        });
        current.check();
        if (fresh.scope !== current.scope) {
          throw new Error("Wall account changed");
        }
        layoutRevision = fresh.revision;
        update({ acknowledged: fresh });
      }
      throw error;
    } finally {
      current.finish();
      if (!current.context.signal.aborted) {
        update({ pending: false });
        announce();
      }
      if (disposed) leave();
    }
  }
  return {
    connect: () => {
      disposed = false;
      join();
      self.follow();
    },
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
    setLayoutDraft: (draft: LayoutDraft) => {
      if (!state.acknowledged) throw new Error("Refresh your wall first");
      if (!state.layoutDraft) layoutRevision = state.acknowledged.revision;
      update({
        layoutDraft: {
          color: draft.color,
          pattern: draft.pattern,
          items: draft.items.map((item) => ({
            placementId: item.placementId,
            saveLocalId: item.saveLocalId,
            photoLocalId: item.photoLocalId,
            layout: { ...item.layout },
          })),
        },
      });
    },
    publishLayout,
    discardDrafts: () => update({ layoutDraft: null }),
    dispose: () => {
      disposed = true;
      // A save under way outlives its screen, and keeps its draft for a retry if it fails.
      if (state.pending) return;
      leave();
      clear();
    },
  };
}
