import { LIMITS } from "../../shared/journal/limits";
import type { WallFrame } from "../../shared/wall/frames";
import { framesBySave, savedFrame } from "../../shared/wall/starting-frame";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

/** The frame an artwork hangs in on its owner's wall, or its own while it isn't hung there. */
export async function artworkFrame(ctx: QueryCtx, save: Doc<"collections">): Promise<WallFrame> {
  const hung = await ctx.db
    .query("wallItems")
    .withIndex("by_save_active", (q) => q.eq("saveId", save._id).eq("active", true))
    .take(LIMITS.wallItems);
  return framesBySave(hung).get(save.localId) ?? savedFrame(save);
}

/** Tells every device editing this wall that its layout is stale. */
export async function advanceWallRevision(ctx: MutationCtx, wallId: Id<"walls">) {
  const wall = await ctx.db.get("walls", wallId);
  if (wall) await ctx.db.patch("walls", wallId, { layoutRevision: wall.layoutRevision + 1 });
  return wall;
}

/** Counts artworks, not placements: a save hung twice is one artwork. Removed or deleted profiles keep their zero. */
export async function refreshPublishedWallCount(
  ctx: MutationCtx,
  wall: Pick<Doc<"walls">, "_id" | "profileId">,
): Promise<void> {
  const profile = await ctx.db.get("profiles", wall.profileId);
  if (!profile?.active) return;
  const items = await ctx.db
    .query("wallItems")
    .withIndex("by_wall_active", (q) => q.eq("wallId", wall._id).eq("active", true))
    .take(LIMITS.wallItems);
  const publishedWallCount = new Set(items.filter((item) => !item.removal).map((item) => item.saveId)).size;
  if (publishedWallCount !== profile.publishedWallCount) {
    await ctx.db.patch("profiles", profile._id, { publishedWallCount });
  }
}

export async function deactivateWallItem(
  ctx: MutationCtx,
  item: Doc<"wallItems">,
  removal?: NonNullable<Doc<"wallItems">["removal"]>,
): Promise<void> {
  await ctx.db.patch("wallItems", item._id, {
    active: false,
    ...(removal ? { removal } : {}),
  });
  const wall = await advanceWallRevision(ctx, item.wallId);
  if (wall) await refreshPublishedWallCount(ctx, wall);
}
