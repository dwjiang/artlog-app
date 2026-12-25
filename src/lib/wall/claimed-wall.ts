import { removeSetting } from "@/db/repos/settings";
import { flushCollectionMedia } from "@/lib/account/collection-sync";
import { captureOwner } from "@/lib/account/owner-store";
import { failureDetails, tagFailure } from "@/lib/failure-step";
import { reportError } from "@/lib/observability";

import { privateWallKey, readPrivateWall } from "./local-wall-repository";
import { layerByOrder, type WallDraft } from "./wall-layout";

type Snapshot = {
  acknowledged: { items: readonly unknown[]; revision?: number } | null;
  layoutDraft: unknown;
  pending: boolean;
};
type Repository = {
  getSnapshot: () => Snapshot;
  subscribe: (listener: () => void) => () => void;
  setLayoutDraft: (draft: WallDraft) => void;
  publishLayout: () => Promise<void>;
  discardDrafts: () => void;
};
type Session = ReturnType<typeof captureOwner>;

// Every open wall claims for itself so each shows the claimed pieces; when two publish, the server's revision check
// turns the later one into a conflict that refetches the published wall.
const claims = new WeakMap<Repository, { session: Session; settled: Promise<void> }>();

/**
 * Publishes the wall a guest arranged before signing in, once the account's wall has been read. An account wall that
 * already has art wins and the guest wall is dropped; a failed publish keeps it for the next read.
 */
export function publishClaimedWall(repository: Repository): Promise<void> {
  const running = claims.get(repository);
  if (running?.session.isCurrent()) return running.settled;
  const session = captureOwner();
  const settled = publish(repository, session)
    .catch((error: unknown) => reportError(error, "wall.claimed.publish", { data: failureDetails(error) }))
    .finally(() => {
      if (claims.get(repository)?.settled === settled) claims.delete(repository);
    });
  claims.set(repository, { session, settled });
  return settled;
}

// Resolves once nothing is saving or waiting to be saved, or the owner session or its wall is gone.
function whenSaved(repository: Repository, session: Session): Promise<Snapshot> {
  const settled = () => {
    const snapshot = repository.getSnapshot();
    return !session.isCurrent() || !snapshot.acknowledged || (!snapshot.pending && !snapshot.layoutDraft);
  };
  return new Promise((resolve) => {
    if (settled()) return resolve(repository.getSnapshot());
    const unsubscribe = repository.subscribe(() => {
      if (!settled()) return;
      unsubscribe();
      resolve(repository.getSnapshot());
    });
  });
}

async function publish(repository: Repository, session: Session) {
  if (!session.owner.startsWith("account:")) return;
  const wall = await readPrivateWall(session.owner);
  const { acknowledged, layoutDraft, pending } = repository.getSnapshot();
  if (!wall || !acknowledged || layoutDraft || pending || !session.isCurrent()) return;
  if (acknowledged.items.length === 0 && wall.items.length > 0) {
    repository.setLayoutDraft({ ...wall, items: layerByOrder(wall.items) });
    const draft = repository.getSnapshot().layoutDraft;
    try {
      // The claimed journal's first sync and uploads can take a while, so they finish before `pending` locks the wall.
      await flushCollectionMedia({
        photoLocalIds: wall.items.flatMap((item) => (item.photoLocalId ? [item.photoLocalId] : [])),
      }).catch((error: unknown) => {
        tagFailure(error, { step: "flush_media" });
        throw error;
      });
      const current = repository.getSnapshot();
      // An owner change or closed screen meanwhile leaves the claim for the next read to settle.
      if (!session.isCurrent() || !current.acknowledged) return;
      if (current.layoutDraft === draft && !current.pending) {
        await repository.publishLayout();
      } else {
        // An edit meanwhile carries the claimed pieces, so once saved it replaces the claim even if it takes them all
        // down. Until then the guest wall stays, and an edit that is discarded instead leaves it for the next read.
        const { acknowledged: settled } = await whenSaved(repository, session);
        const editSaved = session.isCurrent() && !!settled && settled.revision !== acknowledged.revision;
        if (!editSaved) return;
      }
    } catch (error) {
      if (session.isCurrent() && repository.getSnapshot().layoutDraft === draft) repository.discardDrafts();
      throw error;
    }
  }
  await removeSetting(privateWallKey(session.owner));
}
