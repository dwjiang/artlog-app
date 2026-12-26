import { ConvexError, type Infer } from "convex/values";

import type { displayMediaContext, displayMedia } from "../../shared/social/contracts";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx, MutationCtx } from "../_generated/server";
import { advancePublicationRevision } from "./publicationUpdates";
import { deactivateWallItem } from "./wallItems";

/** A save's live photos. An album holds 100; reading one more lets a merge see that it would not fit. */
export function liveAlbumPhotos(ctx: QueryCtx, saveId: Id<"collections">) {
  return ctx.db
    .query("artworkPhotos")
    .withIndex("by_save_deletedAt", (q) => q.eq("saveId", saveId).eq("deletedAt", undefined))
    .take(101);
}
/** A save's live visit links, read one past the 100 it may have like `liveAlbumPhotos`. */
export function liveEncounters(ctx: QueryCtx, saveId: Id<"collections">) {
  return ctx.db
    .query("artworkEncounters")
    .withIndex("by_save_deletedAt", (q) => q.eq("saveId", saveId).eq("deletedAt", undefined))
    .take(101);
}
export async function ownedAlbumPhoto(ctx: QueryCtx, save: Doc<"collections">, localId: string) {
  const photo = await ctx.db
    .query("artworkPhotos")
    .withIndex("by_owner_localId", (q) => q.eq("owner", save.owner).eq("localId", localId))
    .unique();
  if (!photo || photo.saveId !== save._id || photo.deletedAt !== undefined || save.deletedAt !== undefined) {
    throw new ConvexError({ code: "not_found" });
  }
  return photo;
}
type MediaContext = Infer<typeof displayMediaContext>;
type Media = Infer<typeof displayMedia>;
export function photoMedia(photo: Doc<"artworkPhotos">, context: MediaContext): Media {
  return {
    kind: "photo",
    width: photo.width ?? 1,
    height: photo.height ?? 1,
    reference: { ...context, photoLocalId: photo.localId },
    // Advertised only once the copy exists, so the feed-size URL never serves the original first.
    ...(context.kind === "sharedVisit" && photo.feedStorageId ? { feedSize: true as const } : {}),
  };
}
export async function selectedPhotoMedia(
  ctx: QueryCtx,
  save: Doc<"collections">,
  localId: string,
  context: MediaContext,
): Promise<Media> {
  return photoMedia(await ownedAlbumPhoto(ctx, save, localId), context);
}
/** The painting cut out of a photo, or null when the save's crop came from another photo or has not uploaded. */
export function uploadedCrop(save: Doc<"collections">, photoLocalId: string) {
  const { cropStorageId, cropWidth, cropHeight, photoUpdatedAt } = save;
  if (save.cropPhotoLocalId !== photoLocalId || !cropStorageId || !cropWidth || !cropHeight || !photoUpdatedAt) {
    return null;
  }
  return { width: cropWidth, height: cropHeight, cropRevision: photoUpdatedAt };
}
export function cropMedia(save: Doc<"collections">, photoLocalId: string, context: MediaContext): Media | null {
  const crop = uploadedCrop(save, photoLocalId);
  if (!crop) return null;
  return {
    kind: "photo",
    width: crop.width,
    height: crop.height,
    reference: { ...context, photoLocalId, variant: "crop", cropRevision: crop.cropRevision },
  };
}
/** The stored file a media reference names; the caller has already checked that the viewer may see the photo. */
export async function referencedPhotoFile(
  ctx: QueryCtx,
  save: Doc<"collections">,
  { photoLocalId, variant, cropRevision }: MediaContext & { photoLocalId: string },
  size?: "feed",
) {
  const photo = await ownedAlbumPhoto(ctx, save, photoLocalId);
  if (variant === "crop") {
    if (size || save.cropPhotoLocalId !== photo.localId || cropRevision !== save.photoUpdatedAt) {
      throw new ConvexError({ code: "not_found" });
    }
    return save.cropStorageId;
  }
  if (cropRevision !== undefined) throw new ConvexError({ code: "not_found" });
  // Until its copy exists, a photo's feed size is the original.
  return (size === "feed" && photo.storageId && photo.feedStorageId) || photo.storageId;
}

export async function invalidateAlbumPhoto(ctx: MutationCtx, photo: Doc<"artworkPhotos">) {
  const items = await ctx.db
    .query("wallItems")
    .withIndex("by_save_active", (q) => q.eq("saveId", photo.saveId).eq("active", true))
    .take(101);
  for (const item of items) {
    if (item.active && item.photoLocalId === photo.localId) {
      await deactivateWallItem(ctx, item);
    }
  }
  const selections = await ctx.db
    .query("sharedVisitItems")
    .withIndex("by_saveId", (q) => q.eq("saveId", photo.saveId))
    .take(101);
  for (const item of selections) {
    if (item.photoLocalIds?.includes(photo.localId)) {
      const remaining = item.photoLocalIds.filter((id) => id !== photo.localId);
      if (remaining.length > 0) {
        await ctx.db.patch("sharedVisitItems", item._id, { photoLocalIds: remaining });
      } else {
        await ctx.db.delete("sharedVisitItems", item._id);
      }
      const post = await ctx.db.get("sharedVisits", item.publicationId);
      if (post) await advancePublicationRevision(ctx, post);
    }
  }
}
