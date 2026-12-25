import { ConvexError, v } from "convex/values";

import model from "../shared/model/model-version.json";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { httpAction, internalAction, internalQuery, type ActionCtx, type MutationCtx } from "./_generated/server";
import { internalMutation } from "./functions";
import { fileStorage, findFile, queueFileDeletion, reserveFile } from "./lib/fileStorage";
import { narrationCurrent, narrationEntry, narrationFiles } from "./lib/narrationCache";
import { reportBackendError, withErrorReporting } from "./lib/observability";
import { activeProfile } from "./lib/ownership";
import { r2, UPLOAD_LIFETIME_SECONDS } from "./lib/r2";
import { eligibleContribution } from "./lib/recognitionEligibility";
import { isVenueOptedOut } from "./lib/venueOptOut";
import { takeWorkerLease } from "./lib/workerLease";
import schema from "./schema";

// Verifying an import sends storage as many requests at once.
export const SWEEP_BATCH = 32;
// A batch ends within the storage timeout, long before this. Should two sweeps ever overlap, they only repeat deletions.
export const SWEEP_LEASE_MS = 2 * 60_000;
// Far longer than a claim takes to commit.
const SWEEP_LOOKAHEAD_MS = 10_000;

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

/** Starts the file sweep unless one is running. Every change that releases files schedules this, and so does a cron. */
export const expire = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const lease = await takeWorkerLease(ctx, "fileSweepWorker", SWEEP_LEASE_MS);
    if (lease) await ctx.scheduler.runAfter(0, internal.files.sweep, { lease });
    return null;
  },
});

/** Deletes one batch of files at once, then runs again until none are left. */
export const sweep = internalAction({
  args: { lease: v.string() },
  returns: v.null(),
  handler: (ctx, { lease }) =>
    withErrorReporting("files.sweep", async () => {
      const ids = await ctx.runMutation(internal.files.claimDeletions, { lease }).catch(async (error: unknown) => {
        // This run is over, yet changes leave their files to it for as long as its lease lasts.
        await ctx.scheduler.runAfter(SWEEP_LEASE_MS, internal.files.expire, {});
        throw error;
      });
      if (ids === null) return null;
      try {
        if (ids.length > 0) await removeFiles(ctx, ids);
      } finally {
        await ctx.scheduler.runAfter(0, internal.files.sweep, { lease });
      }
      return null;
    }),
});

/**
 * Hands the sweep holding `lease` the next files to delete, or null once it should stop. `expiresAt` is when a sweep may
 * act on an unreferenced file: the end of its lease, of its upload window, of a retry's wait, or of a sweep that died.
 */
export const claimDeletions = internalMutation({
  args: { lease: v.string() },
  returns: v.union(v.null(), v.array(v.id("files"))),
  handler: async (ctx, { lease }) => {
    const worker = await ctx.db.query("fileSweepWorker").first();
    if (worker?.lease !== lease) return null;
    const now = Date.now();
    const leasedUntil = now + SWEEP_LEASE_MS;
    const dueBy = (time: number) =>
      ctx.db.query("files").withIndex("by_expiresAt", (q) => q.gt("expiresAt", 0).lte("expiresAt", time));
    const due = await dueBy(now).take(SWEEP_BATCH);
    if (due.length === 0) {
      // A start that found this sweep running left its files to it. Reading ahead makes their release conflict with this
      // transaction, or shows them here, so the sweep never stops in front of them.
      const next = await dueBy(now + SWEEP_LOOKAHEAD_MS).first();
      if (next) {
        await ctx.db.patch("fileSweepWorker", worker._id, { leasedUntil });
        await ctx.scheduler.runAt(next.expiresAt!, internal.files.sweep, { lease });
      } else {
        await ctx.db.delete("fileSweepWorker", worker._id);
      }
      return null;
    }
    await ctx.db.patch("fileSweepWorker", worker._id, { leasedUntil });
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
        expiresAt: delay > 0 ? now + delay : leasedUntil,
      });
      if (delay > 0) await ctx.scheduler.runAfter(delay, internal.files.expire, {});
      else ids.push(file._id);
    }
    return ids;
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
  for (const delay of delays) await ctx.scheduler.runAfter(delay, internal.files.expire, {});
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
