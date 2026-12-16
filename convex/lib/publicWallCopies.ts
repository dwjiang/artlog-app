import type { Triggers } from "convex-helpers/server/triggers";

import { LIMITS } from "../../shared/journal/limits";
import { internal } from "../_generated/api";
import type { DataModel, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { isUsableProfile } from "./ownership";
import { activeWallItems, publicMediaUrl } from "./publicWall";

// Scheduled syncs start within seconds. One that never started must not block the item's removals for good.
const LOST_SYNC_MS = 10 * 60_000;

/** Schedules a sync of the item's CDN copies unless one is already waiting to start. */
export async function queuePublicWallCopies(ctx: MutationCtx, itemId: Id<"wallItems">): Promise<void> {
  if (!publicMediaUrl()) return;
  const queued = await ctx.db
    .query("publicWallCopyJobs")
    .withIndex("by_itemId", (q) => q.eq("itemId", itemId))
    .first();
  if (queued && queued._creationTime > Date.now() - LOST_SYNC_MS) return;
  if (queued) await ctx.db.delete("publicWallCopyJobs", queued._id);
  await ctx.db.insert("publicWallCopyJobs", { itemId });
  await ctx.scheduler.runAfter(0, internal.publicWallCopies.sync, { itemId });
}

async function queueSave(ctx: MutationCtx, saveId: Id<"collections">) {
  const items = await ctx.db
    .query("wallItems")
    .withIndex("by_save_active", (q) => q.eq("saveId", saveId).eq("active", true))
    .take(LIMITS.wallItems);
  for (const item of items) await queuePublicWallCopies(ctx, item._id);
}

function changed<D>(oldDoc: D | null, newDoc: D | null, fields: readonly (keyof D)[]) {
  return !oldDoc || !newDoc || fields.some((field) => JSON.stringify(oldDoc[field]) !== JSON.stringify(newDoc[field]));
}

/**
 * Resyncs every wall item whose published files could change: anything `publishedWallFiles` reads. Inserts of saves
 * and photos need no sync, since no item can show them yet.
 */
export function registerPublicWallCopies(triggers: Triggers<DataModel>) {
  triggers.register("wallItems", async (ctx, { id, oldDoc, newDoc }) => {
    const fields = ["active", "removal", "photoLocalId", "saveId", "saveLocalId", "wallId", "profileId"] as const;
    if (publicMediaUrl() && changed(oldDoc, newDoc, fields)) await queuePublicWallCopies(ctx, id);
  });
  triggers.register("collections", async (ctx, { id, oldDoc, newDoc }) => {
    const fields = [
      "deletedAt",
      "owner",
      "localId",
      "cropPhotoLocalId",
      "cropStorageId",
      "cropWidth",
      "cropHeight",
      "photoUpdatedAt",
    ] as const;
    if (publicMediaUrl() && oldDoc && changed(oldDoc, newDoc, fields)) await queueSave(ctx, id);
  });
  triggers.register("artworkPhotos", async (ctx, { oldDoc, newDoc }) => {
    const fields = ["storageId", "deletedAt", "saveId", "localId", "owner"] as const;
    if (!publicMediaUrl() || !oldDoc || !changed(oldDoc, newDoc, fields)) return;
    for (const saveId of new Set([oldDoc.saveId, newDoc?.saveId])) {
      if (saveId) await queueSave(ctx, saveId);
    }
  });
  // Account deletion and moderation both end here: each leaves the profile unusable.
  triggers.register("profiles", async (ctx, { id, oldDoc, newDoc }) => {
    if (!publicMediaUrl() || isUsableProfile(oldDoc) === isUsableProfile(newDoc)) return;
    const wall = await ctx.db
      .query("walls")
      .withIndex("by_profileId", (q) => q.eq("profileId", id))
      .unique();
    for (const item of await activeWallItems(ctx, wall)) await queuePublicWallCopies(ctx, item._id);
  });
}
