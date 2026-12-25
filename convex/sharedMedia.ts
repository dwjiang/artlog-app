import { ConvexError, v } from "convex/values";

import { sharedVisitMediaContext, validateMediaContext } from "../shared/social/contracts";
import { internalQuery } from "./_generated/server";
import { referencedPhotoFile } from "./lib/albumMedia";
import { resolveDisplayAsset } from "./lib/displayMedia";
import { fileStorage } from "./lib/fileStorage";
import { optionalProfile } from "./lib/ownership";
import { projectArtwork } from "./lib/projections";
import { requireSharedVisitItem } from "./lib/publicationAccess";

export const authorize = internalQuery({
  args: { context: sharedVisitMediaContext, size: v.optional(v.literal("feed")) },
  returns: v.string(),
  handler: async (ctx, { context, size }) => {
    validateMediaContext(context);
    const profile = await optionalProfile(ctx);
    const { item, save } = await requireSharedVisitItem(ctx, context.postId, context.itemId, profile?._id);
    if (context.photoLocalId && !item.photoLocalIds?.includes(context.photoLocalId)) {
      throw new ConvexError({ code: "not_found" });
    }
    if (context.photoLocalId) {
      const storageId = await referencedPhotoFile(ctx, save, { ...context, photoLocalId: context.photoLocalId }, size);
      if (!storageId) throw new ConvexError({ code: "not_found" });
      return storageId;
    }
    if (size || context.variant || context.cropRevision !== undefined) throw new ConvexError({ code: "not_found" });
    const asset = await resolveDisplayAsset(ctx, save);
    if (!asset?.storageId || projectArtwork(save, asset, context).media.kind !== "derivative") {
      throw new ConvexError({ code: "not_found" });
    }
    // A media row must never turn a reusable owner photo into a social derivative.
    const file = await fileStorage.getMetadata(ctx, asset.storageId);
    if (!file || file.ownerPhoto) throw new ConvexError({ code: "not_found" });
    return asset.storageId;
  },
});
