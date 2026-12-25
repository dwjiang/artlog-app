import { ConvexError, v } from "convex/values";

import model from "../shared/model/model-version.json";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { httpAction, internalAction, internalQuery, type ActionCtx, type MutationCtx } from "./_generated/server";
import { internalMutation } from "./functions";
import { fileStorage, findFile, queueFileDeletion, reserveFile, scheduleFileSweep } from "./lib/fileStorage";
import { narrationCurrent, narrationEntry, narrationFiles } from "./lib/narrationCache";
import { reportBackendError, withErrorReporting } from "./lib/observability";
import { activeProfile } from "./lib/ownership";
import { r2, UPLOAD_LIFETIME_SECONDS } from "./lib/r2";
import { eligibleContribution } from "./lib/recognitionEligibility";
import { isVenueOptedOut } from "./lib/venueOptOut";
import schema from "./schema";

// Verifying an import sends storage as many requests at once.
export const SWEEP_BATCH = 32;
// Longer than an action's maximum lifetime: a sweep that died cannot race the one that takes its files over.
const SWEEP_CLAIM_MS = 60 * 60 * 1000;

export const reserve = internalMutation({
  args: { contentType: v.string(), size: v.number() },
  returns: v.id("files"),
  handler: (ctx, args) => reserveFile(ctx, args.contentType, args.size),
});

export const metadata = internalQuery({
  args: { id: v.id("files") },
  returns: v.union(schema.doc("files"), v.null()),
  handler: (ctx, { id }) => findFile(ctx, id),
});

export const complete = internalMutation({
  args: { id: v.id("files"), sha256: v.string() },
  returns: v.null(),
  handler: async (ctx, { id, sha256 }) => {
    const file = await findFile(ctx, id);
    if (file?.state === "ready" && file.sha256 === sha256) return null;
    if (!file || file.state !== "pending" || (file.expiresAt ?? 0) <= Date.now()) {
      throw new ConvexError({ code: "file_missing" });
    }
    await ctx.db.patch("files", file._id, { state: "ready", sha256 });
    return null;
  },
});

export const discard = internalMutation({
  args: { id: v.id("files") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    await queueFileDeletion(ctx, id);
    return null;
  },
});

export const expire = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await scheduleFileSweep(ctx);
    return null;
  },
});

// A sweep deletes one batch at once and starts the next one when it is done, so the files that one change releases
// hold a single scheduler slot. Each further change that comes while files are waiting starts a sweep of its own.
export const sweep = internalAction({
  args: {},
  returns: v.null(),
  handler: (ctx) =>
    withErrorReporting("files.sweep", async () => {
      const { ids, more } = await ctx.runMutation(internal.files.claimDeletions, {});
      try {
        if (ids.length > 0) await removeFiles(ctx, ids);
      } finally {
        if (more) await ctx.scheduler.runAfter(0, internal.files.sweep, {});
      }
      return null;
    }),
});

// `expiresAt` is when a sweep may act on an unreferenced file: the end of its lease, of its upload window, of a
// retry's wait, or of the claim of a sweep that never finished.
export const claimDeletions = internalMutation({
  args: {},
  returns: v.object({ ids: v.array(v.id("files")), more: v.boolean() }),
  handler: async (ctx) => {
    const now = Date.now();
    const due = await ctx.db
      .query("files")
      .withIndex("by_expiresAt", (q) => q.gt("expiresAt", 0).lte("expiresAt", now))
      .take(SWEEP_BATCH);
    const ids = [];
    for (const file of due) {
      if (file.refCount > 0) {
        await ctx.db.patch("files", file._id, { expiresAt: undefined });
        continue;
      }
      // A direct-upload URL can still be used until it expires. Delete only after that window.
      const delay = file.uploadOwner
        ? Math.max(0, Math.ceil(file._creationTime + (UPLOAD_LIFETIME_SECONDS + 60) * 1000 - now))
        : 0;
      await ctx.db.patch("files", file._id, {
        state: "deleting",
        publicDownload: false,
        expiresAt: now + (delay || SWEEP_CLAIM_MS),
      });
      if (delay > 0) await ctx.scheduler.runAfter(delay, internal.files.sweep, {});
      else ids.push(file._id);
    }
    return { ids, more: due.length === SWEEP_BATCH };
  },
});

async function removeFiles(ctx: ActionCtx, ids: Id<"files">[]): Promise<void> {
  const deleted: Id<"files">[] = [];
  const failed: Id<"files">[] = [];
  let failure: unknown;
  const results = await Promise.allSettled(ids.map((id) => r2.remove(id)));
  for (const [index, result] of results.entries()) {
    if (result.status === "fulfilled") {
      deleted.push(ids[index]);
    } else {
      failed.push(ids[index]);
      failure ??= result.reason;
    }
  }
  if (failed.length > 0) {
    await reportBackendError(failure, "files.delete", { diagnostics: { failed: failed.length, batch: ids.length } });
  }
  await ctx.runMutation(internal.files.settleDeletions, { deleted, failed });
}

async function settle(ctx: MutationCtx, deleted: Id<"files">[], failed: Id<"files">[]): Promise<void> {
  for (const id of deleted) {
    const file = await findFile(ctx, id);
    if (file?.state === "deleting") await ctx.db.delete("files", id);
  }
  const delays = new Set<number>();
  for (const id of failed) {
    const file = await findFile(ctx, id);
    if (file?.state !== "deleting") continue;
    const deleteAttempts = file.deleteAttempts + 1;
    const delay = Math.min(3600, 2 ** Math.min(deleteAttempts, 12)) * 1000;
    await ctx.db.patch("files", id, { deleteAttempts, expiresAt: Date.now() + delay });
    delays.add(delay);
  }
  for (const delay of delays) await ctx.scheduler.runAfter(delay, internal.files.sweep, {});
}

export const settleDeletions = internalMutation({
  args: { deleted: v.array(v.id("files")), failed: v.array(v.id("files")) },
  returns: v.null(),
  handler: async (ctx, { deleted, failed }) => {
    await settle(ctx, deleted, failed);
    return null;
  },
});

// Scheduled jobs outlive a deploy. `deleteRemote` and `deletionResult` finish the ones that name a single file.
export const deleteRemote = internalAction({
  args: { id: v.id("files") },
  returns: v.null(),
  handler: (ctx, { id }) =>
    withErrorReporting("files.deleteRemote", async () => {
      const file = await ctx.runQuery(internal.files.metadata, { id });
      if (file?.state === "deleting") await removeFiles(ctx, [id]);
      return null;
    }),
});

export const deletionResult = internalMutation({
  args: { id: v.id("files"), success: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { id, success }) => {
    await settle(ctx, success ? [id] : [], success ? [] : [id]);
    return null;
  },
});

export const download = httpAction(async (ctx, request) => {
  const headers = { "Cache-Control": "no-store" };
  try {
    const params = new URL(request.url).searchParams;
    const raw = params.get("id");
    const id = raw
      ? await ctx.runQuery(internal.files.downloadable, {
          id: raw,
          artworkId: params.get("artworkId") ?? undefined,
          render: params.get("render") ?? undefined,
          venueId: params.get("venueId") ?? undefined,
          version: params.get("version") ?? undefined,
        })
      : null;
    if (!id) return new Response(null, { status: 404, headers });
    return new Response(null, { status: 302, headers: { ...headers, Location: await r2.downloadUrl(id) } });
  } catch (error) {
    await reportBackendError(error, "files.download");
    return new Response(null, { status: 503, headers });
  }
});

export const downloadable = internalQuery({
  args: {
    id: v.string(),
    artworkId: v.optional(v.string()),
    render: v.optional(v.string()),
    venueId: v.optional(v.string()),
    version: v.optional(v.string()),
  },
  returns: v.union(v.id("files"), v.null()),
  handler: async (ctx, { id, artworkId: rawArtworkId, render, venueId: rawVenueId, version }) => {
    const fileId = ctx.db.normalizeId("files", id);
    const file = fileId ? await fileStorage.getMetadata(ctx, fileId) : null;
    if (!file?.publicDownload) return null;
    if (file.contributionCrop) {
      for await (const contribution of ctx.db
        .query("contributions")
        .withIndex("by_cropStorageId", (q) => q.eq("cropStorageId", file._id))) {
        if (await eligibleContribution(ctx, contribution)) return file._id;
      }
      return null;
    }
    // Older file rows also need live source authorization; a retained public flag cannot grant access on its own.
    if (file.contentType === "audio/mpeg") {
      const artworkId = rawArtworkId ? ctx.db.normalizeId("artworks", rawArtworkId) : null;
      const artwork = artworkId ? await ctx.db.get("artworks", artworkId) : null;
      const entry = artworkId ? await narrationEntry(ctx, artworkId) : null;
      return artwork
        && entry?.claim
        && entry.claim === render
        && narrationCurrent(entry, artwork)
        && narrationFiles(entry).includes(file._id)
        ? file._id
        : null;
    }
    if (file.contentType === "application/json") {
      const venueId = rawVenueId ? ctx.db.normalizeId("museums", rawVenueId) : null;
      const venue = venueId ? await ctx.db.get("museums", venueId) : null;
      if (!venue || (await isVenueOptedOut(ctx, venue))) return null;
      const row = await ctx.db
        .query("museumDownloads")
        .withIndex("by_venue", (q) => q.eq("venueId", venue._id))
        .unique();
      const pack = row?.published;
      return pack?.count
        && pack.version === version
        && pack.modelVersion === model.modelVersion
        && pack.chunks.some((part) => part.storageId === file._id)
        ? file._id
        : null;
    }
    let profilePhoto = false;
    for await (const profile of ctx.db
      .query("profiles")
      .withIndex("by_photoStorageId", (q) => q.eq("photoStorageId", file._id))) {
      profilePhoto = true;
      if (await activeProfile(ctx, profile._id)) return file._id;
    }
    return profilePhoto ? null : file._id;
  },
});
