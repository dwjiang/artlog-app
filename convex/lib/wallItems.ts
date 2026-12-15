import { LIMITS } from "../../shared/journal/limits";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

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
  const wall = await ctx.db.get("walls", item.wallId);
  if (wall) {
    await ctx.db.patch("walls", wall._id, { layoutRevision: wall.layoutRevision + 1 });
    await refreshPublishedWallCount(ctx, wall);
  }
}
