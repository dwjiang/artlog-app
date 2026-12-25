import { ConvexError, v } from "convex/values";

import {
  albumEncounter,
  albumPhoto,
  type RefusedAlbumRows,
  validateAlbumEncounter,
  validateAlbumPhoto,
} from "../shared/collection/album";
import { isRevision, LIMITS, utf8Bytes } from "../shared/journal/limits";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { mutation } from "./functions";
import { invalidateAlbumPhoto } from "./lib/albumMedia";
import { deleteUnreferencedAlbumPhoto } from "./lib/collectionPhotos";
import { deleteSave } from "./lib/journal";
import { findOwnedSave, findOwnedVisit, nextChangeVersion, requireJournalOwner } from "./lib/ownership";
import { advancePublicationRevision } from "./lib/publicationUpdates";
import { limitDevice } from "./lib/rateLimits";
import { mergeSavedRecognition } from "./lib/savedRecognition";
import schema from "./schema";

/** The save now holding what was filed under this one: itself, or where a chain of merges ends. */
async function mergeSurvivor(ctx: MutationCtx, save: Doc<"collections">): Promise<Doc<"collections">> {
  const target = save.mergedInto && (await ctx.db.get("collections", save.mergedInto));
  return target ? mergeSurvivor(ctx, target) : save;
}

// A phone can list a row ahead of the deletion that makes room for it.
function deletionsFirst<Row extends { deletedAt?: number }>(rows: Row[]): Row[] {
  return rows.toSorted((a, b) => Number(a.deletedAt === undefined) - Number(b.deletedAt === undefined));
}

export const sync = mutation({
  args: {
    scope: v.string(),
    since: v.number(),
    photos: v.array(albumPhoto),
    encounters: v.array(albumEncounter),
  },
  returns: v.object({
    photos: v.array(schema.doc("artworkPhotos")),
    encounters: v.array(schema.doc("artworkEncounters")),
    checkpoint: v.number(),
    hasMore: v.boolean(),
    saves: v.array(schema.doc("collections")),
    visits: v.array(schema.doc("visits")),
  }),
  handler: async (ctx, args) => {
    const { owner, device } = await requireJournalOwner(ctx, args.scope);
    await limitDevice(ctx, "sync", device._id);
    if (
      !isRevision(args.since)
      || args.photos.length + args.encounters.length > 50
      || utf8Bytes(args) > LIMITS.batchBytes
    ) {
      throw new ConvexError({ code: "invalid_sync" });
    }
    const refused: RefusedAlbumRows = { photos: [], encounters: [] };
    for (const input of deletionsFirst(args.photos)) {
      validateAlbumPhoto(input);
      const named = await findOwnedSave(ctx, owner, input.savedLocalId);
      if (!named) throw new ConvexError({ code: "not_found" });
      if (input.visitLocalId && !(await findOwnedVisit(ctx, owner, input.visitLocalId))) {
        throw new ConvexError({ code: "not_found" });
      }
      const existing = await ctx.db
        .query("artworkPhotos")
        .withIndex("by_owner_localId", (q) => q.eq("owner", owner).eq("localId", input.localId))
        .unique();
      if (existing && existing.capturedAt !== input.capturedAt) {
        throw new ConvexError({ code: "invalid_photo" });
      }
      if (existing?.deletedAt !== undefined) continue;
      let save = await mergeSurvivor(ctx, named);
      // A deleted save takes only its own photos with it, never one that already moved to another save.
      if (save.deletedAt !== undefined && existing) {
        save = (await ctx.db.get("collections", existing.saveId)) ?? save;
      }
      const deletedAt = save.deletedAt ?? input.deletedAt;
      // A photo sent under a save it is not kept in still gets a new version, so the reply moves the phone's copy.
      if (
        existing
        && existing.savedLocalId === input.savedLocalId
        && existing.visitLocalId === input.visitLocalId
        && existing.kind === input.kind
        && existing.caption === input.caption
        && existing.deletedAt === deletedAt
      ) {
        continue;
      }
      if (
        deletedAt === undefined
        && (!existing || existing.saveId !== save._id)
        && (
          await ctx.db
            .query("artworkPhotos")
            .withIndex("by_save_deletedAt", (q) => q.eq("saveId", save._id).eq("deletedAt", undefined))
            .take(100)
        ).length >= 100
      ) {
        refused.photos.push(input.localId);
        continue;
      }
      const fields = {
        ...input,
        savedLocalId: save.localId,
        // The first visit assignment wins, including over stale offline edits that still carry no visit.
        visitLocalId: existing?.visitLocalId ?? input.visitLocalId,
        caption: input.caption,
        deletedAt,
        owner,
        saveId: save._id,
        updatedAt: Date.now(),
        changeVersion: await nextChangeVersion(ctx, owner),
      };
      if (existing) {
        await ctx.db.patch("artworkPhotos", existing._id, fields);
        if (deletedAt !== undefined || existing.saveId !== save._id) {
          await invalidateAlbumPhoto(ctx, existing);
        }
        if (deletedAt !== undefined) await deleteUnreferencedAlbumPhoto(ctx, existing);
      } else {
        await ctx.db.insert("artworkPhotos", fields);
      }
    }
    const links = [];
    for (const { note: _note, ...input } of args.encounters) {
      validateAlbumEncounter(input);
      const named = await findOwnedSave(ctx, owner, input.savedLocalId);
      const visit = await findOwnedVisit(ctx, owner, input.visitLocalId);
      if (!named || !visit) throw new ConvexError({ code: "not_found" });
      const save = await mergeSurvivor(ctx, named);
      // A phone stamps a deleted save's own time on its visit links; any other time is the person's removal.
      const removedAt = input.deletedAt === named.deletedAt ? undefined : input.deletedAt;
      // Removing the merged-away save from a visit does not remove the survivor, which may be there in its own right.
      if (save._id !== named._id && removedAt !== undefined) continue;
      links.push({ input, save, visit, deletedAt: save.deletedAt ?? visit.deletedAt ?? removedAt });
    }
    for (const { input, save, visit, deletedAt } of deletionsFirst(links)) {
      const existing = await ctx.db
        .query("artworkEncounters")
        .withIndex("by_save_visit", (q) => q.eq("saveId", save._id).eq("visitId", visit._id))
        .unique();
      if (existing && existing.deletedAt === deletedAt) {
        continue;
      }
      if (
        deletedAt === undefined
        && (!existing || existing.deletedAt !== undefined)
        && (
          await ctx.db
            .query("artworkEncounters")
            .withIndex("by_save_deletedAt", (q) => q.eq("saveId", save._id).eq("deletedAt", undefined))
            .take(100)
        ).length >= 100
      ) {
        // Named as the phone sent it: a full merge survivor is not the save its row is filed under.
        refused.encounters.push({ savedLocalId: input.savedLocalId, visitLocalId: input.visitLocalId });
        continue;
      }
      const fields = {
        ...input,
        savedLocalId: save.localId,
        deletedAt,
        owner,
        saveId: save._id,
        visitId: visit._id,
        updatedAt: Date.now(),
        changeVersion: await nextChangeVersion(ctx, owner),
      };
      if (existing) await ctx.db.patch("artworkEncounters", existing._id, fields);
      else await ctx.db.insert("artworkEncounters", fields);
      if (deletedAt !== undefined) {
        const publication = await ctx.db
          .query("sharedVisits")
          .withIndex("by_visitId", (q) => q.eq("visitId", visit._id))
          .unique();
        if (publication) {
          const items = await ctx.db
            .query("sharedVisitItems")
            .withIndex("by_saveId", (q) => q.eq("saveId", save._id))
            .take(101);
          for (const item of items) {
            if (item.publicationId === publication._id) {
              await ctx.db.delete("sharedVisitItems", item._id);
            }
          }
          await advancePublicationRevision(ctx, publication);
        }
      }
    }
    // Older builds mark a whole answered batch as synced, so a partly refused batch has to fail as a whole.
    if (refused.photos.length + refused.encounters.length > 0) {
      throw new ConvexError({ code: "album_full", ...refused });
    }
    const photos = await ctx.db
      .query("artworkPhotos")
      .withIndex("by_owner_changeVersion", (q) => q.eq("owner", owner).gt("changeVersion", args.since))
      .take(51);
    const encounters = await ctx.db
      .query("artworkEncounters")
      .withIndex("by_owner_changeVersion", (q) => q.eq("owner", owner).gt("changeVersion", args.since))
      .take(51);
    const changes = [...photos, ...encounters].sort((a, b) => a.changeVersion - b.changeVersion).slice(0, 50);
    const checkpoint = changes.at(-1)?.changeVersion ?? args.since;
    const selectedPhotos = photos.filter((row) => row.changeVersion <= checkpoint);
    const selectedEncounters = encounters.filter((row) => row.changeVersion <= checkpoint);
    const saves = await Promise.all(
      [...new Set([...selectedPhotos, ...selectedEncounters].map((row) => row.saveId))].map((id) =>
        ctx.db.get("collections", id),
      ),
    );
    const visitIds = [
      ...new Set([
        ...selectedEncounters.map((row) => row.visitId),
        ...saves.flatMap((row) => (row?.visitId ? [row.visitId] : [])),
      ]),
    ];
    const visits = await Promise.all(visitIds.map((id) => ctx.db.get("visits", id)));
    for (const row of selectedPhotos) {
      if (row.visitLocalId && !visits.some((visit) => visit?.localId === row.visitLocalId)) {
        visits.push(await findOwnedVisit(ctx, owner, row.visitLocalId));
      }
    }
    return {
      saves: saves.filter((row) => row !== null),
      visits: visits.filter((row) => row !== null),
      photos: photos.filter((row) => row.changeVersion <= checkpoint),
      encounters: encounters.filter((row) => row.changeVersion <= checkpoint),
      checkpoint,
      hasMore: photos.length + encounters.length > changes.length,
    };
  },
});

export const merge = mutation({
  args: {
    scope: v.string(),
    sourceLocalId: v.string(),
    targetLocalId: v.string(),
  },
  returns: v.object({
    saves: v.array(schema.doc("collections")),
    photos: v.array(schema.doc("artworkPhotos")),
    encounters: v.array(schema.doc("artworkEncounters")),
  }),
  handler: async (ctx, args) => {
    const { owner, device } = await requireJournalOwner(ctx, args.scope);
    const source = await findOwnedSave(ctx, owner, args.sourceLocalId);
    const target = await findOwnedSave(ctx, owner, args.targetLocalId);
    if (!source || !target || source._id === target._id || target.deletedAt !== undefined) {
      throw new ConvexError({ code: "not_found" });
    }
    const targetPhotos = await ctx.db
      .query("artworkPhotos")
      .withIndex("by_save_deletedAt", (q) => q.eq("saveId", target._id).eq("deletedAt", undefined))
      .take(101);
    const sourcePhotos = await ctx.db
      .query("artworkPhotos")
      .withIndex("by_save_deletedAt", (q) => q.eq("saveId", source._id).eq("deletedAt", undefined))
      .take(101);
    const sourceEncounters = await ctx.db
      .query("artworkEncounters")
      .withIndex("by_save_deletedAt", (q) => q.eq("saveId", source._id).eq("deletedAt", undefined))
      .take(101);
    const targetEncounters = await ctx.db
      .query("artworkEncounters")
      .withIndex("by_save_deletedAt", (q) => q.eq("saveId", target._id).eq("deletedAt", undefined))
      .take(101);
    if (source.deletedAt === undefined) {
      if (
        targetPhotos.length + sourcePhotos.filter((photo) => photo.deletedAt === undefined).length > 100
        || new Set([...sourceEncounters, ...targetEncounters].map((row) => row.visitId)).size > 100
      ) {
        throw new ConvexError({ code: "album_full" });
      }
      for (const photo of sourcePhotos) {
        if (photo.deletedAt === undefined) {
          await invalidateAlbumPhoto(ctx, photo);
          await ctx.db.patch("artworkPhotos", photo._id, {
            saveId: target._id,
            savedLocalId: target.localId,
            updatedAt: Date.now(),
            changeVersion: await nextChangeVersion(ctx, owner),
          });
        }
      }
      for (const row of sourceEncounters) {
        if (row.deletedAt === undefined) {
          const prior = await ctx.db
            .query("artworkEncounters")
            .withIndex("by_save_visit", (q) => q.eq("saveId", target._id).eq("visitId", row.visitId))
            .unique();
          const fields = {
            owner,
            saveId: target._id,
            savedLocalId: target.localId,
            visitId: row.visitId,
            visitLocalId: row.visitLocalId,
            deletedAt: undefined,
            updatedAt: Date.now(),
            changeVersion: await nextChangeVersion(ctx, owner),
          };
          if (prior) await ctx.db.patch("artworkEncounters", prior._id, fields);
          else await ctx.db.insert("artworkEncounters", fields);
        }
      }
      await ctx.db.patch("collections", target._id, {
        updatedAt: Date.now(),
        updatedBy: device._id,
        changeVersion: await nextChangeVersion(ctx, owner),
      });
      await mergeSavedRecognition(ctx, source._id, target._id);
      await deleteSave(ctx, owner, device._id, source, target._id);
    }
    return {
      saves: [(await ctx.db.get("collections", source._id))!, (await ctx.db.get("collections", target._id))!],
      photos: [
        ...(await ctx.db
          .query("artworkPhotos")
          .withIndex("by_save_deletedAt", (q) => q.eq("saveId", target._id).eq("deletedAt", undefined))
          .take(101)),
        ...(await ctx.db
          .query("artworkPhotos")
          .withIndex("by_save_deletedAt", (q) => q.eq("saveId", source._id).eq("deletedAt", undefined))
          .take(101)),
      ],
      encounters: [
        ...(await ctx.db
          .query("artworkEncounters")
          .withIndex("by_save_deletedAt", (q) => q.eq("saveId", target._id).eq("deletedAt", undefined))
          .take(101)),
        ...(await Promise.all(sourceEncounters.map((row) => ctx.db.get("artworkEncounters", row._id)))).filter(
          (row) => row !== null,
        ),
      ],
    };
  },
});
