import { applyAlbum } from "@/db/repos/artwork-album";
import { upsertFromRemote } from "@/db/repos/saved-works";
import { flushCollectionMedia } from "@/lib/account/collection-sync";
import { captureOwner } from "@/lib/account/owner-store";
import { requestCollectionSync } from "@/lib/account/sync-events";
import { convex } from "@/lib/convex-client";
import { removeUnreferencedPhotos } from "@/lib/files/unreferenced-photos";
import { reportError } from "@/lib/observability";

import { api } from "../../../convex/_generated/api";

export type MergeStep = "flush_media" | "merge" | "apply";
export type MergeOutcome =
  | { kind: "offline" }
  | { kind: "superseded" }
  | { kind: "merged" }
  | { kind: "failed"; step: MergeStep };

/** Combines a duplicate saved artwork into another. The server merge commits it; this phone then applies the result. */
export async function mergeSavedWorks(sourceLocalId: string, targetLocalId: string): Promise<MergeOutcome> {
  const session = captureOwner();
  if (!session.scope) return { kind: "offline" };
  let step: MergeStep = "flush_media";
  try {
    await flushCollectionMedia({ saveLocalIds: [sourceLocalId, targetLocalId] });
    if (!session.isCurrent()) return { kind: "superseded" };
    step = "merge";
    const result = await convex.mutation(api.artworkAlbums.merge, {
      scope: session.scope,
      sourceLocalId,
      targetLocalId,
    });
    if (!session.isCurrent()) return { kind: "superseded" };
    step = "apply";
    await removeUnreferencedPhotos(await upsertFromRemote(result.saves, session.owner));
    applyAlbum(result.photos, result.encounters, session.owner);
    return { kind: "merged" };
  } catch (cause) {
    reportError(cause, "collection.artwork.merge", { data: { step } });
    // The server already combined them, so a sync brings this phone's copies in line.
    if (step === "apply") requestCollectionSync();
    return { kind: "failed", step };
  }
}
