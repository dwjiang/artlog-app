import { ConvexError, type Infer } from "convex/values";

import { LIMITS } from "../../shared/journal/limits";
import type { displayMedia } from "../../shared/social/contracts";
import type { Doc, Id } from "../_generated/dataModel";
import { env, type QueryCtx } from "../_generated/server";
import { ownedAlbumPhoto } from "./albumMedia";
import { resolveDisplayAsset } from "./displayMedia";
import { matchesRecord, projectWallArtwork } from "./projections";
import { requirePublicWallItem } from "./publicationAccess";

export async function activeWallItems(ctx: QueryCtx, wall: Doc<"walls"> | null) {
  return wall
    ? ctx.db
        .query("wallItems")
        .withIndex("by_wall_active", (q) => q.eq("wallId", wall._id).eq("active", true))
        .take(LIMITS.wallItems)
    : [];
}

/**
 * The CDN origin of the public bucket, or null where wall photos are served only through Convex. Copies need the cache
 * purge credentials too, so a removed photo never stays cached.
 */
export function publicMediaUrl(): string | null {
  const { PUBLIC_MEDIA_BUCKET, PUBLIC_MEDIA_URL, CLOUDFLARE_ZONE_ID, CLOUDFLARE_CACHE_PURGE_TOKEN } = env;
  return PUBLIC_MEDIA_BUCKET && PUBLIC_MEDIA_URL && CLOUDFLARE_ZONE_ID && CLOUDFLARE_CACHE_PURGE_TOKEN
    ? PUBLIC_MEDIA_URL.replace(/\/+$/, "")
    : null;
}

/** The save's crop when it was cut from this photo; the wall shows it in the photo's place. */
function wallCrop(save: Doc<"collections">, photo: Doc<"artworkPhotos">) {
  const { cropStorageId, cropWidth, cropHeight, photoUpdatedAt } = save;
  return save.cropPhotoLocalId === photo.localId && cropStorageId && cropWidth && cropHeight && photoUpdatedAt
    ? { storageId: cropStorageId, width: cropWidth, height: cropHeight, revision: photoUpdatedAt }
    : null;
}

/** The files a wall item publishes: its album photo and, when the save's crop was cut from that photo, the crop. */
export async function publishedWallFiles(ctx: QueryCtx, itemId: Id<"wallItems">): Promise<Id<"files">[]> {
  try {
    const { item, save } = await requirePublicWallItem(ctx, itemId);
    if (!item.photoLocalId) return [];
    const photo = await ownedAlbumPhoto(ctx, save, item.photoLocalId);
    return [photo.storageId, wallCrop(save, photo)?.storageId].filter((id) => id !== undefined);
  } catch (error) {
    if (error instanceof ConvexError && error.data.code === "not_found") return [];
    throw error;
  }
}

/**
 * A published wall photo, or its crop where the wall shows one. Once its CDN copy exists, `url` loads it from there;
 * the reference stays for builds that predate the CDN.
 */
export async function wallPhotoMedia(
  ctx: QueryCtx,
  save: Doc<"collections">,
  { itemId, photoLocalId, crop }: { itemId: Id<"wallItems">; photoLocalId: string; crop: boolean },
): Promise<Infer<typeof displayMedia>> {
  const photo = await ownedAlbumPhoto(ctx, save, photoLocalId);
  const reference = { kind: "wallItem" as const, itemId, photoLocalId };
  const cut = crop ? wallCrop(save, photo) : null;
  const media = cut
    ? {
        kind: "photo" as const,
        width: cut.width,
        height: cut.height,
        reference: { ...reference, variant: "crop" as const, cropRevision: cut.revision },
      }
    : { kind: "photo" as const, width: photo.width ?? 1, height: photo.height ?? 1, reference };
  const storageId = cut?.storageId ?? photo.storageId;
  const base = publicMediaUrl();
  const copy =
    base && storageId
      ? await ctx.db
          .query("publicWallCopies")
          .withIndex("by_item_storage", (q) => q.eq("itemId", itemId).eq("storageId", storageId))
          .first()
      : null;
  return copy ? { ...media, url: `${base}/${copy.key}` } : media;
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
      projection.artwork.media = await wallPhotoMedia(ctx, current.save, {
        itemId: item._id,
        photoLocalId: item.photoLocalId,
        crop: true,
      });
    }
    return { ...current, projection };
  } catch (error) {
    if (error instanceof ConvexError && error.data.code === "not_found") {
      return null;
    }
    throw error;
  }
}
