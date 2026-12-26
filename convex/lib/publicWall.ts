import { ConvexError } from "convex/values";

import { LIMITS } from "../../shared/journal/limits";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { cropMedia, selectedPhotoMedia } from "./albumMedia";
import { resolveDisplayAsset } from "./displayMedia";
import { matchesRecord, projectWallArtwork } from "./projections";
import { requirePublicWallItem } from "./publicationAccess";

export function findWall(ctx: QueryCtx, profileId: Id<"profiles">) {
  return ctx.db
    .query("walls")
    .withIndex("by_profileId", (q) => q.eq("profileId", profileId))
    .unique();
}
export async function activeWallItems(ctx: QueryCtx, wall: Doc<"walls"> | null) {
  return wall
    ? ctx.db
        .query("wallItems")
        .withIndex("by_wall_active", (q) => q.eq("wallId", wall._id).eq("active", true))
        .take(LIMITS.wallItems)
    : [];
}
/** The item as its public wall shows it, or null once it is no longer public. */
export async function publicWallProjection(ctx: QueryCtx, item: Doc<"wallItems">) {
  try {
    const current = await requirePublicWallItem(ctx, item._id);
    const projection = projectWallArtwork(
      current.item,
      current.save,
      await resolveDisplayAsset(ctx, current.save),
      await matchesRecord(ctx, current.save),
    );
    if (item.photoLocalId) {
      const context = { kind: "wallItem", itemId: item._id } as const;
      const photo = await selectedPhotoMedia(ctx, current.save, item.photoLocalId, context);
      projection.artwork.media = cropMedia(current.save, item.photoLocalId, context) ?? photo;
    }
    return { ...current, projection };
  } catch (error) {
    if (error instanceof ConvexError && error.data.code === "not_found") {
      return null;
    }
    throw error;
  }
}
