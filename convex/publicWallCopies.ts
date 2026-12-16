import { v } from "convex/values";

import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { internalMutation } from "./functions";
import { fileStorage } from "./lib/fileStorage";
import { reportBackendError } from "./lib/observability";
import { publicMediaUrl, publishedWallFiles } from "./lib/publicWall";
import { queuePublicWallCopies } from "./lib/publicWallCopies";
import { publicR2 } from "./lib/r2";

// Six retries back off from one minute to 32, about an hour in all, so a CDN outage doesn't leave a removed photo up.
const MAX_RETRIES = 6;
const BACKFILL_PAGE_SIZE = 200;

/** What a sync must do to match the item's copies to the files it publishes now. */
export const claim = internalMutation({
  args: { itemId: v.id("wallItems") },
  returns: v.object({
    copy: v.array(v.id("files")),
    remove: v.array(v.object({ copyId: v.id("publicWallCopies"), key: v.string() })),
  }),
  handler: async (ctx, { itemId }) => {
    const jobs = await ctx.db
      .query("publicWallCopyJobs")
      .withIndex("by_itemId", (q) => q.eq("itemId", itemId))
      .take(10);
    for (const job of jobs) await ctx.db.delete("publicWallCopyJobs", job._id);
    const published = new Set(await publishedWallFiles(ctx, itemId));
    const copies = await ctx.db
      .query("publicWallCopies")
      .withIndex("by_item_storage", (q) => q.eq("itemId", itemId))
      .take(20);
    return {
      copy: [...published].filter((storageId) => !copies.some((copy) => copy.storageId === storageId)),
      remove: copies.filter((copy) => !published.has(copy.storageId)).map(({ _id, key }) => ({ copyId: _id, key })),
    };
  },
});

/** Records an uploaded copy, or returns false when the item stopped publishing the file while it uploaded. */
export const record = internalMutation({
  args: { itemId: v.id("wallItems"), storageId: v.id("files"), key: v.string() },
  returns: v.boolean(),
  handler: async (ctx, copy) => {
    const existing = await ctx.db
      .query("publicWallCopies")
      .withIndex("by_item_storage", (q) => q.eq("itemId", copy.itemId).eq("storageId", copy.storageId))
      .first();
    if (existing || !(await publishedWallFiles(ctx, copy.itemId)).includes(copy.storageId)) return false;
    await ctx.db.insert("publicWallCopies", copy);
    return true;
  },
});

export const forget = internalMutation({
  args: { copyId: v.id("publicWallCopies") },
  returns: v.null(),
  handler: async (ctx, { copyId }) => {
    if (await ctx.db.get("publicWallCopies", copyId)) await ctx.db.delete("publicWallCopies", copyId);
    return null;
  },
});

/**
 * Uploads the item's missing copies and deletes the ones it no longer publishes. Concurrent syncs of one item are safe:
 * `record` rechecks the item before keeping a copy, and deletion tolerates objects that are already gone.
 */
export const sync = internalAction({
  args: { itemId: v.id("wallItems"), retry: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { itemId, retry = 0 }) => {
    try {
      const { copy, remove } = await ctx.runMutation(internal.publicWallCopies.claim, { itemId });
      const base = publicMediaUrl();
      if (!base) return null;
      for (const { copyId, key } of remove) {
        // Deleting first means a cache miss after the purge can't fetch the object back into the cache.
        await publicR2.remove(key);
        await publicR2.purge([`${base}/${key}`]);
        await ctx.runMutation(internal.publicWallCopies.forget, { copyId });
      }
      for (const storageId of copy) {
        const blob = await fileStorage.get(ctx, storageId);
        if (!blob) continue;
        // Cloudflare caches by file extension unless a cache rule says otherwise.
        const key = `${crypto.randomUUID()}.jpg`;
        await publicR2.put(key, blob);
        // No query handed out this key, so the CDN never cached it.
        if (!(await ctx.runMutation(internal.publicWallCopies.record, { itemId, storageId, key }))) {
          await publicR2.remove(key);
        }
      }
    } catch (error) {
      await reportBackendError(error, "publicWallCopies.sync");
      if (retry < MAX_RETRIES) {
        await ctx.scheduler.runAfter(60_000 * 2 ** retry, internal.publicWallCopies.sync, { itemId, retry: retry + 1 });
      }
    }
    return null;
  },
});

/** Queues a sync for every wall item, a page at a time. Run it once a deployment is configured; reruns are safe. */
export const backfill = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("wallItems").paginate({ cursor: cursor ?? null, numItems: BACKFILL_PAGE_SIZE });
    for (const item of page.page) await queuePublicWallCopies(ctx, item._id);
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.publicWallCopies.backfill, { cursor: page.continueCursor });
    }
    return null;
  },
});
