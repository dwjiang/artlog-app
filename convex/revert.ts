import { ConvexError, type Infer, v } from "convex/values";

import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction, internalQuery, type MutationCtx } from "./_generated/server";
import { removeContribution } from "./contributionRemoval";
import { clearDocent, holdFactSheet } from "./docent";
import { feedbackChanged } from "./feedbackReplay";
import { internalMutation } from "./functions";
import { bumpCounter } from "./ingest";
import { patchArtworkContent } from "./lib/artworkContent";
import { revokeContributionMedia } from "./lib/displayMedia";
import { fileStorage } from "./lib/fileStorage";
import { patchObjectDetails, readObjectDetails, readObjectOrb } from "./lib/objectDetails";
import { reportBackendError, withErrorReporting } from "./lib/observability";
import { deleteOrbIfUnreferenced } from "./lib/orbStorage";
import { evidenceDeviceIds, loadProposalEvidence } from "./lib/proposalEvidence";
import { deleteVector } from "./lib/vectorStore";
import { dropLinkedView } from "./linkedViews";
import { readyForReview, reassessProposal } from "./placements";
import { closeMultiView, queueMultiView } from "./promotion";
import { deleteEmbedding } from "./scanEmbeddings";
import schema from "./schema";

// Outer cascades select small pages; each object's child tables are cleaned in separate transactions.
const CHUNK = 25;
const CHUNK_BYTES = 2 * 1024 * 1024;
const cursorArg = v.union(v.string(), v.null());
type RevertCleanup = NonNullable<Doc<"objects">["revertCleanup"]>;
const CLEANUP_PHASES: RevertCleanup["phase"][] = ["vectors", "descriptors", "placements", "contributions"];
const REVERT_POLL_MS = 50;
const REVERT_POLL_MAX_MS = 1000;
// A cleanup page runs in milliseconds; a position this old means the chain failed and stopped.
const REVERT_STALL_MS = 2 * 60_000;

export async function beginRevert(ctx: MutationCtx, object: Doc<"objects">, reason: string): Promise<void> {
  if (object.reverted) return;
  await ctx.db.patch("objects", object._id, {
    reverted: true,
    revertedReason: reason,
    revertCleanup: { phase: CLEANUP_PHASES[0], cursor: null },
  });
  const details = await readObjectDetails(ctx, object);
  await patchObjectDetails(ctx, object, {
    thumbnailStorageId: undefined,
    ...(details?.thumbnailStorageId ? { imageRef: undefined } : {}),
  });
  if (details?.thumbnailStorageId && (await fileStorage.getMetadata(ctx, details.thumbnailStorageId))) {
    await fileStorage.delete(ctx, details.thumbnailStorageId);
  }
  // Convex runs a scheduled mutation exactly once, so cleanup does not depend on the caller surviving.
  await ctx.scheduler.runAfter(0, internal.revert.cleanupObjectPage, { objectId: object._id });
}

// Rows reverted before cleanup positions were persisted start over from the first phase.
async function scheduleCleanup(ctx: MutationCtx, object: Doc<"objects">): Promise<void> {
  if (object.revertCleanup === undefined) {
    await ctx.db.patch("objects", object._id, { revertCleanup: { phase: CLEANUP_PHASES[0], cursor: null } });
  }
  await ctx.scheduler.runAfter(0, internal.revert.cleanupObjectPage, { objectId: object._id });
}

// Begins a revert, or restarts the cleanup chain of one whose chain was lost.
export async function resumeRevert(ctx: MutationCtx, object: Doc<"objects">, reason: string): Promise<void> {
  if (!object.reverted) return beginRevert(ctx, object, reason);
  if (object.revertCompletedAt === undefined) await scheduleCleanup(ctx, object);
}

export const beginObjectRevert = internalMutation({
  args: { objectId: v.id("objects"), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, { objectId, reason }) => {
    const object = await ctx.db.get("objects", objectId);
    if (!object) throw new ConvexError({ code: "object_not_found" });
    // Leave a running chain alone. A rights retry explicitly restarts unfinished chains before launching the pass.
    if (object.reverted && object.revertCompletedAt === undefined && object.revertCleanup === undefined) {
      await scheduleCleanup(ctx, object);
    } else {
      await beginRevert(ctx, object, reason);
    }
    return null;
  },
});

async function cleanupPage(
  ctx: MutationCtx,
  object: Doc<"objects">,
  { phase, cursor }: RevertCleanup,
): Promise<string | null> {
  const objectId = object._id;
  const options = { cursor, numItems: 64, maximumBytesRead: 1024 * 1024 };
  switch (phase) {
    case "vectors": {
      const page = await ctx.db
        .query("vectors")
        .withIndex("by_objectId_modelVersion_source", (q) => q.eq("objectId", objectId))
        .paginate(options);
      for (const row of page.page) await deleteVector(ctx, row);
      await bumpCounter(ctx, "vectors", -page.page.length);
      return page.isDone ? null : page.continueCursor;
    }
    case "descriptors": {
      const reference = await readObjectOrb(ctx, object);
      if (reference) {
        await patchObjectDetails(ctx, object, { orb: undefined });
        await deleteOrbIfUnreferenced(ctx, reference.storageId);
        await bumpCounter(ctx, "descriptors", -1);
      }
      return null;
    }
    case "placements": {
      const page = await ctx.db
        .query("placements")
        .withIndex("by_objectId", (q) => q.eq("objectId", objectId))
        .paginate(options);
      for (const row of page.page) {
        if (row.closedAt === undefined) {
          await ctx.db.patch("placements", row._id, { closedAt: Date.now() });
        }
      }
      return page.isDone ? null : page.continueCursor;
    }
    case "contributions": {
      const page = await ctx.db
        .query("contributions")
        .withIndex("by_object_device", (q) => q.eq("indexedObjectId", objectId))
        .paginate(options);
      for (const row of page.page) {
        await removeContribution(ctx, row, "object_reverted");
      }
      return page.isDone ? null : page.continueCursor;
    }
  }
}

// Each page advances the persisted position, so a restarted chain shares the work with any chain still running.
// Restarting from the first phase is also safe: deletion, closing and rejection are idempotent.
export const cleanupObjectPage = internalMutation({
  args: { objectId: v.id("objects") },
  returns: v.null(),
  handler: async (ctx, { objectId }) => {
    const object = await ctx.db.get("objects", objectId);
    if (!object?.reverted) throw new ConvexError({ code: "object_not_reverted" });
    if (object.revertCompletedAt !== undefined) return null;
    const position: RevertCleanup = object.revertCleanup ?? { phase: CLEANUP_PHASES[0], cursor: null };
    const cursor = await cleanupPage(ctx, object, position);
    const phase: RevertCleanup["phase"] | undefined =
      cursor === null ? CLEANUP_PHASES[CLEANUP_PHASES.indexOf(position.phase) + 1] : position.phase;
    if (phase === undefined) {
      await ctx.db.patch("objects", objectId, { revertCleanup: undefined, revertCompletedAt: Date.now() });
      return null;
    }
    await ctx.db.patch("objects", objectId, { revertCleanup: { phase, cursor } });
    await ctx.scheduler.runAfter(0, internal.revert.cleanupObjectPage, { objectId });
    return null;
  },
});

// Changes whenever the cleanup advances; null once it has completed.
export const objectRevertPosition = internalQuery({
  args: { objectId: v.id("objects") },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { objectId }) => {
    const object = await ctx.db.get("objects", objectId);
    if (!object?.reverted) throw new ConvexError({ code: "object_not_reverted" });
    return object.revertCompletedAt === undefined ? JSON.stringify(object.revertCleanup ?? null) : null;
  },
});

// Waits for the scheduled chain rather than cleaning pages itself: a second writer would conflict with the chain on
// every page, and this action's mutations get only bounded conflict retries.
// Actions call this directly: ctx.runAction rebuilds errors, so an outer reporter would send a reported stall again.
async function revertAndWait(ctx: ActionCtx, objectId: Id<"objects">, reason: string): Promise<void> {
  await ctx.runMutation(internal.revert.beginObjectRevert, {
    objectId,
    reason,
  });
  let position: string | null = null;
  let movedAt = Date.now();
  for (let delay = REVERT_POLL_MS; ; delay = Math.min(delay * 2, REVERT_POLL_MAX_MS)) {
    const next = await ctx.runQuery(internal.revert.objectRevertPosition, { objectId });
    if (next === null) return;
    if (next !== position) {
      position = next;
      movedAt = Date.now();
    } else if (Date.now() - movedAt > REVERT_STALL_MS) {
      const stalled = new ConvexError({ code: "object_revert_stalled" });
      await reportBackendError(stalled, "revert.revertObjectById");
      throw stalled;
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}

export const revertObjectById = internalAction({
  args: { objectId: v.id("objects"), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, { objectId, reason }) => {
    await revertAndWait(ctx, objectId, reason);
    return null;
  },
});

function paging(cursor: string | null) {
  return { cursor, numItems: CHUNK, maximumBytesRead: CHUNK_BYTES };
}

export async function resetMultiView(ctx: MutationCtx, row: Doc<"feedback">): Promise<number> {
  const vector = row.multiViewVectorId ? await ctx.db.get("vectors", row.multiViewVectorId) : null;
  if (vector) {
    await deleteVector(ctx, vector);
    await ctx.scheduler.runAfter(0, internal.revert.requeueDuplicateViews, {
      vectorId: vector._id,
      cursor: null,
    });
  }
  await ctx.db.patch("feedback", row._id, {
    multiViewAt: undefined,
    multiViewVectorId: undefined,
    multiViewDuplicateVectorId: undefined,
    multiViewAgreement: undefined,
    multiViewClosedReason: undefined,
  });
  return Number(vector !== null);
}

export const requeueDuplicateViews = internalMutation({
  args: { vectorId: v.id("vectors"), cursor: cursorArg },
  returns: v.null(),
  handler: async (ctx, { vectorId, cursor }) => {
    const page = await ctx.db
      .query("feedback")
      .withIndex("by_multiViewDuplicateVectorId", (q) => q.eq("multiViewDuplicateVectorId", vectorId))
      .paginate(paging(cursor));
    for (const row of page.page) await resetMultiView(ctx, row);
    await queueMultiView(ctx, page.page);
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.revert.requeueDuplicateViews, {
        vectorId,
        cursor: page.continueCursor,
      });
    }
    return null;
  },
});

// Paging phases only: settling ends in complete or stalled below, and only revertDevice leaves stalled.
const NEXT_PHASE = {
  contributions: "scans",
  scans: "proposals",
  proposals: "feedback",
  feedback: "firstWitness",
  firstWitness: "secondWitness",
  secondWitness: "settling",
} as const satisfies Partial<Record<Doc<"deviceRemovals">["phase"], Doc<"deviceRemovals">["phase"]>>;
// Settling waits on other jobs. Doubling the delay keeps a job that never finishes from spinning this
// one; after ~20 minutes without progress the job parks for an operator to re-run revertDevice.
const SETTLE_MAX_DELAY_MS = 60_000;
const MAX_SETTLE_ATTEMPTS = 30;

// Each pass carries the job's resumeRevision, so a resume retires every pass scheduled before it.
async function scheduleRemovalPass(
  ctx: MutationCtx,
  jobId: Id<"deviceRemovals">,
  revision: number,
  delayMs = 0,
): Promise<void> {
  await ctx.scheduler.runAfter(delayMs, internal.revert.cleanupDevicePage, { jobId, revision });
}

export const revertDevice = internalMutation({
  args: { deviceId: v.id("devices"), reason: v.string() },
  returns: v.id("deviceRemovals"),
  handler: async (ctx, { deviceId, reason }) => {
    const device = await ctx.db.get("devices", deviceId);
    if (!device) throw new ConvexError({ code: "device_not_found" });
    await ctx.db.patch("devices", deviceId, { banned: true, bannedReason: reason });
    const existing = await ctx.db
      .query("deviceRemovals")
      .withIndex("by_device", (q) => q.eq("deviceId", deviceId))
      .unique();
    if (existing) {
      if (existing.phase !== "complete") {
        const revision = existing.resumeRevision + 1;
        await ctx.db.patch("deviceRemovals", existing._id, {
          resumeRevision: revision,
          ...(existing.phase === "stalled" ? { phase: "settling", settleAttempts: 0 } : {}),
        });
        await scheduleRemovalPass(ctx, existing._id, revision);
      }
      return existing._id;
    }
    const jobId = await ctx.db.insert("deviceRemovals", {
      deviceId,
      reason,
      phase: "contributions",
      cursor: null,
      processed: 0,
      settled: 0,
      settleAttempts: 0,
      resumeRevision: 0,
      startedAt: Date.now(),
    });
    await scheduleRemovalPass(ctx, jobId, 0);
    return jobId;
  },
});

export const cleanupDevicePage = internalMutation({
  // A pass without a revision continues the current chain.
  args: { jobId: v.id("deviceRemovals"), revision: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { jobId, revision }) => {
    const job = await ctx.db.get("deviceRemovals", jobId);
    if (
      !job
      || job.phase === "complete"
      || job.phase === "stalled"
      || (revision !== undefined && revision !== job.resumeRevision)
    ) {
      return null;
    }
    const device = await ctx.db.get("devices", job.deviceId);
    if (!device?.banned) throw new ConvexError({ code: "device_not_banned" });
    const { deviceId } = job;
    const options = paging(job.cursor);
    let nextCursor: string | null = null;
    let processed = 0;
    if (job.phase === "settling") {
      const dependencies = await ctx.db
        .query("removalDependencies")
        .withIndex("by_job", (q) => q.eq("jobId", jobId))
        .take(CHUNK);
      let settled = 0;
      for (const dependency of dependencies) {
        // A resumed job re-schedules whatever each unsettled dependency is waiting on, since the
        // original scheduled work may have been lost.
        const retry = (dependency.resumeRevision ?? 0) < job.resumeRevision;
        if (retry) {
          await ctx.db.patch("removalDependencies", dependency._id, {
            resumeRevision: job.resumeRevision,
          });
        }
        if (dependency.objectId) {
          const entryRebuild = await ctx.db
            .query("entryRebuilds")
            .withIndex("by_object", (q) => q.eq("objectId", dependency.objectId!))
            .first();
          const feedbackRebuild = await ctx.db
            .query("feedbackRebuilds")
            .withIndex("by_object", (q) => q.eq("objectId", dependency.objectId!))
            .first();
          if (entryRebuild || feedbackRebuild) {
            if (retry && entryRebuild) {
              await ctx.scheduler.runAfter(0, internal.contributionRemoval.rebuildPage, {
                jobId: entryRebuild._id,
              });
            }
            if (retry && feedbackRebuild) {
              await ctx.scheduler.runAfter(0, internal.feedbackReplay.rebuildPage, {
                jobId: feedbackRebuild._id,
              });
            }
            continue;
          }
          const object = await ctx.db.get("objects", dependency.objectId);
          if (object?.reverted && object.revertCompletedAt === undefined) {
            if (retry) await resumeRevert(ctx, object, job.reason);
            continue;
          }
        }
        if (
          dependency.contributionId
          && (await ctx.db
            .query("mediaAssets")
            .withIndex("by_contribution_revoked", (q) =>
              q.eq("provenance.contributionId", dependency.contributionId).eq("revokedAt", undefined),
            )
            .first())
        ) {
          if (retry) {
            await revokeContributionMedia(ctx, dependency.contributionId);
          }
          continue;
        }
        if (dependency.feedbackId) {
          const row = await ctx.db.get("feedback", dependency.feedbackId);
          if (
            row?.multiViewAgreement
            && [row.multiViewAgreement.firstDeviceId, row.multiViewAgreement.secondDeviceId].includes(deviceId)
          ) {
            if (retry) {
              await ctx.scheduler.runAfter(0, internal.promotion.reassessView, {
                feedbackId: row._id,
              });
            }
            continue;
          }
        }
        if (
          dependency.vectorId
          && (await ctx.db
            .query("feedback")
            .withIndex("by_multiViewDuplicateVectorId", (q) => q.eq("multiViewDuplicateVectorId", dependency.vectorId))
            .first())
        ) {
          if (retry) {
            await ctx.scheduler.runAfter(0, internal.revert.requeueDuplicateViews, {
              vectorId: dependency.vectorId,
              cursor: null,
            });
          }
          continue;
        }
        if (
          dependency.scanId
          && (await ctx.db
            .query("vectors")
            .withIndex("by_scanId", (q) => q.eq("scanId", dependency.scanId))
            .first())
        ) {
          if (retry) {
            await ctx.scheduler.runAfter(0, internal.revert.cleanupScanVectors, {
              scanId: dependency.scanId,
              jobId,
              cursor: null,
            });
          }
          continue;
        }
        if (dependency.proposalId) {
          const proposal = await ctx.db.get("placementProposals", dependency.proposalId);
          if (
            proposal?.status === "promoted"
            && !readyForReview(
              evidenceDeviceIds(await loadProposalEvidence(ctx, proposal._id)),
              proposal.firstSeenAt,
              proposal.lastSeenAt,
            )
          ) {
            if (proposal.revertedAt === undefined) {
              if (retry) await reassessProposal(ctx, proposal._id);
              continue;
            }
            const placement = proposal.promotion
              ? await ctx.db.get("placements", proposal.promotion.placementId)
              : null;
            const object =
              proposal.kind === "new_object" && placement ? await ctx.db.get("objects", placement.objectId) : null;
            if (object && object.revertCompletedAt === undefined) {
              if (retry) await resumeRevert(ctx, object, "proposal_evidence_removed");
              continue;
            }
          }
        }
        await ctx.db.delete("removalDependencies", dependency._id);
        settled++;
      }
      const done = dependencies.length === 0;
      const settleAttempts = settled || done ? 0 : job.settleAttempts + 1;
      const stalled = !done && settleAttempts >= MAX_SETTLE_ATTEMPTS;
      await ctx.db.patch("deviceRemovals", jobId, {
        settled: job.settled + settled,
        settleAttempts,
        phase: done ? "complete" : stalled ? "stalled" : "settling",
        completedAt: done ? Date.now() : undefined,
      });
      if (stalled) {
        await ctx.scheduler.runAfter(0, internal.revert.reportStall, { operation: "revert.removalStalled" });
      } else if (!done) {
        await scheduleRemovalPass(
          ctx,
          jobId,
          job.resumeRevision,
          Math.min(SETTLE_MAX_DELAY_MS, 100 * 2 ** settleAttempts),
        );
      }
      return null;
    }
    if (job.phase === "contributions") {
      const page = await ctx.db
        .query("contributions")
        .withIndex("by_deviceId", (q) => q.eq("deviceId", deviceId))
        .paginate(options);
      for (const row of page.page) {
        await removeContribution(ctx, row, "device_reverted");
        await ctx.db.insert("removalDependencies", {
          jobId,
          contributionId: row._id,
          objectId: row.indexedObjectId,
        });
      }
      nextCursor = page.isDone ? null : page.continueCursor;
      processed = page.page.length;
    } else if (job.phase === "scans") {
      const page = await ctx.db
        .query("scans")
        .withIndex("by_device_localId", (q) => q.eq("deviceId", deviceId))
        .paginate(options);
      for (const scan of page.page) {
        await ctx.scheduler.runAfter(0, internal.revert.cleanupScanVectors, {
          scanId: scan._id,
          jobId,
          cursor: null,
        });
        await ctx.db.insert("removalDependencies", { jobId, scanId: scan._id });
      }
      nextCursor = page.isDone ? null : page.continueCursor;
      processed = page.page.length;
    } else if (job.phase === "proposals") {
      const page = await ctx.db
        .query("proposalEvidence")
        .withIndex("by_device", (q) => q.eq("deviceId", deviceId))
        .paginate(options);
      for (const link of page.page) {
        await reassessProposal(ctx, link.proposalId);
        await ctx.db.insert("removalDependencies", {
          jobId,
          proposalId: link.proposalId,
        });
      }
      nextCursor = page.isDone ? null : page.continueCursor;
      processed = page.page.length;
    } else if (job.phase === "feedback") {
      const page = await ctx.db
        .query("feedbackEvents")
        .withIndex("by_device", (q) => q.eq("deviceId", deviceId))
        .paginate(options);
      for (const event of page.page) {
        await feedbackChanged(ctx, event.objectId);
        await ctx.db.insert("removalDependencies", {
          jobId,
          objectId: event.objectId,
        });
      }
      nextCursor = page.isDone ? null : page.continueCursor;
      processed = page.page.length;
    } else {
      const query =
        job.phase === "firstWitness"
          ? ctx.db
              .query("feedback")
              .withIndex("by_multiViewFirstDevice", (q) => q.eq("multiViewAgreement.firstDeviceId", deviceId))
          : ctx.db
              .query("feedback")
              .withIndex("by_multiViewSecondDevice", (q) => q.eq("multiViewAgreement.secondDeviceId", deviceId));
      const page = await query.paginate(options);
      for (const row of page.page) {
        await ctx.scheduler.runAfter(0, internal.promotion.reassessView, {
          feedbackId: row._id,
        });
        await ctx.db.insert("removalDependencies", {
          jobId,
          feedbackId: row._id,
        });
      }
      nextCursor = page.isDone ? null : page.continueCursor;
      processed = page.page.length;
    }
    const phase = nextCursor === null ? NEXT_PHASE[job.phase] : job.phase;
    await ctx.db.patch("deviceRemovals", jobId, {
      phase,
      cursor: nextCursor,
      processed: job.processed + processed,
      completedAt: undefined,
    });
    await scheduleRemovalPass(ctx, jobId, job.resumeRevision);
    return null;
  },
});

// Parked work waits for an operator to resume it; the report names only the kind of work, never a device or request.
export const reportStall = internalAction({
  args: { operation: v.union(v.literal("revert.removalStalled"), v.literal("revert.rightsStalled")) },
  returns: v.null(),
  handler: async (_ctx, { operation }) => {
    await reportBackendError(new Error("Background work stalled"), operation);
    return null;
  },
});

export const cleanupScanVectors = internalMutation({
  args: {
    scanId: v.id("scans"),
    jobId: v.id("deviceRemovals"),
    cursor: cursorArg,
  },
  returns: v.null(),
  handler: async (ctx, { scanId, jobId, cursor }) => {
    const scan = await ctx.db.get("scans", scanId);
    if (scan) await deleteEmbedding(ctx, scan.embeddingId);
    for (const feedback of await ctx.db
      .query("feedback")
      .withIndex("by_scan_object", (q) => q.eq("scanId", scanId))
      .take(32)) {
      await deleteEmbedding(ctx, feedback.embeddingId);
    }
    const page = await ctx.db
      .query("vectors")
      .withIndex("by_scanId", (q) => q.eq("scanId", scanId))
      .paginate(paging(cursor));
    for (const vector of page.page) {
      await deleteVector(ctx, vector);
      await ctx.scheduler.runAfter(0, internal.revert.requeueDuplicateViews, {
        vectorId: vector._id,
        cursor: null,
      });
      await ctx.db.insert("removalDependencies", {
        jobId,
        vectorId: vector._id,
      });
    }
    await bumpCounter(ctx, "vectors", -page.page.length);
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.revert.cleanupScanVectors, {
        scanId,
        jobId,
        cursor: page.continueCursor,
      });
    }
    return null;
  },
});

export const removalProgress = internalQuery({
  args: { deviceId: v.id("devices") },
  returns: v.union(schema.doc("deviceRemovals"), v.null()),
  handler: (ctx, { deviceId }) =>
    ctx.db
      .query("deviceRemovals")
      .withIndex("by_device", (q) => q.eq("deviceId", deviceId))
      .unique(),
});

const rightsTarget = v.union(
  v.object({
    kind: v.literal("venue"),
    venueId: v.id("museums"),
    optOutId: v.id("optOuts"),
  }),
  v.object({
    kind: v.literal("artwork"),
    artworkId: v.id("artworks"),
    takedownId: v.id("takedowns"),
  }),
  v.object({ kind: v.literal("object"), takedownId: v.id("takedowns") }),
);
type RightsTarget = Infer<typeof rightsTarget>;
type RightsStep = NonNullable<Doc<"optOuts">["progress"]>["step"];
// A step without a revision belongs to the request's first chain.
const revisionArg = v.optional(v.number());
// Longer than an action's 10-minute limit, so a page of objects still being reverted is never re-driven.
const RIGHTS_STALL_MS = 15 * 60_000;
const MAX_RIGHTS_REDRIVES = 3;

async function loadRightsRequest(ctx: MutationCtx, target: RightsTarget) {
  return target.kind === "venue"
    ? await ctx.db.get("optOuts", target.optOutId)
    : await ctx.db.get("takedowns", target.takedownId);
}

// The revision a step may advance the request with, or null once the request is applied or a resume retired the step.
async function rightsRevision(
  ctx: MutationCtx,
  target: RightsTarget,
  revision: number | undefined,
): Promise<number | null> {
  const request = await loadRightsRequest(ctx, target);
  if (!request || request.appliedAt !== undefined) return null;
  const current = request.progress?.revision ?? 0;
  return (revision ?? 0) === current ? current : null;
}

// Every cascade step goes through here: record the step about to run, or mark the request applied.
async function advanceRights(
  ctx: MutationCtx,
  target: RightsTarget,
  revision: number,
  next: { step: RightsStep; cursor: string | null } | null,
  redrives = 0,
): Promise<void> {
  const patch = next
    ? { progress: { ...next, revision, ...(redrives > 0 ? { redrives } : {}) } }
    : { appliedAt: Date.now(), progress: undefined };
  if (target.kind === "venue") await ctx.db.patch("optOuts", target.optOutId, patch);
  else await ctx.db.patch("takedowns", target.takedownId, patch);
  if (!next) return;
  const { step, cursor } = next;
  if (target.kind === "venue") {
    const args = { venueId: target.venueId, optOutId: target.optOutId, cursor, revision };
    if (step === "feedback") await ctx.scheduler.runAfter(0, internal.revert.revertVenueFeedback, args);
    else if (step === "linkedViews") await ctx.scheduler.runAfter(0, internal.revert.revertVenueLinkedViews, args);
    else await ctx.scheduler.runAfter(0, internal.revert.revertVenueObjects, args);
  } else if (target.kind === "artwork") {
    await ctx.scheduler.runAfter(0, internal.revert.revertArtworkObjects, {
      artworkId: target.artworkId,
      takedownId: target.takedownId,
      cursor,
      revision,
    });
  } else {
    const takedown = await ctx.db.get("takedowns", target.takedownId);
    if (takedown?.target.kind !== "object") throw new ConvexError({ code: "not_found" });
    await scheduleRightsObjects(
      ctx,
      target,
      { cursor, revision },
      { objectIds: [takedown.target.objectId], proposalIds: [], next: null },
    );
  }
}

// Actions are not retried and one that times out reports nothing, so a watchdog checks that the page landed.
async function scheduleRightsObjects(
  ctx: MutationCtx,
  target: RightsTarget,
  progress: { cursor: string | null; revision: number },
  page: { objectIds: Id<"objects">[]; proposalIds: Id<"placementProposals">[]; next: string | null },
): Promise<void> {
  // A failed cleanup transaction leaves its cursor but loses its successor. Restart from that cursor on redrive.
  if (progress.revision > 0) {
    for (const objectId of page.objectIds) {
      const object = await ctx.db.get("objects", objectId);
      if (object?.reverted && object.revertCompletedAt === undefined) await scheduleCleanup(ctx, object);
    }
  }
  await ctx.scheduler.runAfter(RIGHTS_STALL_MS, internal.revert.watchRightsObjects, { target, ...progress });
  await ctx.scheduler.runAfter(0, internal.revert.revertRightsObjects, {
    objectIds: page.objectIds,
    proposalIds: page.proposalIds,
    target,
    cursor: page.next,
    revision: progress.revision,
  });
}

// Re-drives a page of objects whose action failed or timed out, then parks the request for resumeRightsRequest.
export const watchRightsObjects = internalMutation({
  args: { target: rightsTarget, cursor: cursorArg, revision: v.number() },
  returns: v.null(),
  handler: async (ctx, { target, cursor, revision }) => {
    const request = await loadRightsRequest(ctx, target);
    const progress = request?.appliedAt === undefined ? request?.progress : undefined;
    if (progress?.step !== "objects" || progress.cursor !== cursor || progress.revision !== revision) return null;
    const redrives = progress.redrives ?? 0;
    if (redrives >= MAX_RIGHTS_REDRIVES) {
      await ctx.scheduler.runAfter(0, internal.revert.reportStall, { operation: "revert.rightsStalled" });
    } else {
      await advanceRights(ctx, target, revision + 1, { step: "objects", cursor }, redrives + 1);
    }
    return null;
  },
});

// Ends a page of reverted objects: continues at `cursor`, or marks the request applied when no page is left.
export const completeRightsRequest = internalMutation({
  args: { target: rightsTarget, cursor: v.optional(cursorArg), revision: revisionArg },
  returns: v.null(),
  handler: async (ctx, { target, cursor = null, revision }) => {
    const current = await rightsRevision(ctx, target, revision);
    if (current === null) return null;
    await advanceRights(ctx, target, current, cursor === null ? null : { step: "objects", cursor });
    return null;
  },
});

// Re-runs an unapplied opt-out or takedown from its recorded step, retiring any chain still scheduled for it.
export const resumeRightsRequest = internalMutation({
  args: { requestId: v.union(v.id("optOuts"), v.id("takedowns")) },
  returns: v.null(),
  handler: async (ctx, { requestId }) => {
    const optOutId = ctx.db.normalizeId("optOuts", requestId);
    const takedownId = ctx.db.normalizeId("takedowns", requestId);
    const optOut = optOutId ? await ctx.db.get("optOuts", optOutId) : null;
    const takedown = takedownId ? await ctx.db.get("takedowns", takedownId) : null;
    const target: RightsTarget | null = optOut
      ? { kind: "venue", venueId: optOut.target.venueId, optOutId: optOut._id }
      : takedown?.target.kind === "artwork"
        ? { kind: "artwork", artworkId: takedown.target.artworkId, takedownId: takedown._id }
        : takedown
          ? { kind: "object", takedownId: takedown._id }
          : null;
    const request = optOut ?? takedown;
    if (!target || !request) throw new ConvexError({ code: "not_found" });
    if (request.appliedAt !== undefined) return null;
    await advanceRights(
      ctx,
      target,
      (request.progress?.revision ?? 0) + 1,
      request.progress
        ? { step: request.progress.step, cursor: request.progress.cursor }
        : { step: target.kind === "venue" ? "feedback" : "objects", cursor: null },
    );
    return null;
  },
});

export const revertRightsObjects = internalAction({
  args: {
    objectIds: v.array(v.id("objects")),
    proposalIds: v.array(v.id("placementProposals")),
    target: rightsTarget,
    cursor: cursorArg,
    revision: revisionArg,
  },
  returns: v.null(),
  // Actions are not retried; a failure leaves the request at this page until watchRightsObjects re-runs it.
  handler: (ctx, { objectIds, proposalIds, target, cursor, revision }) =>
    withErrorReporting("revert.revertRightsObjects", async () => {
      const reason = target.kind === "venue" ? `opt_out: ${target.venueId}` : `takedown: ${target.takedownId}`;
      for (const proposalId of proposalIds) {
        await ctx.runMutation(internal.placements.revertMove, { proposalId });
      }
      for (const objectId of objectIds) {
        await revertAndWait(ctx, objectId, reason);
      }
      await ctx.runMutation(internal.revert.completeRightsRequest, { target, cursor, revision });
      return null;
    }),
});

export const applyOptOut = internalMutation({
  args: { venueId: v.id("museums"), requester: v.string() },
  returns: v.id("optOuts"),
  handler: async (ctx, { venueId, requester }) => {
    const venue = await ctx.db.get("museums", venueId);
    if (!venue) throw new ConvexError({ code: "venue_not_found" });
    const optOutId = await ctx.db.insert("optOuts", {
      target: { kind: "venue", venueId },
      requester,
      receivedAt: Date.now(),
    });
    await ctx.db.patch("museums", venueId, { optOut: true });
    await advanceRights(ctx, { kind: "venue", venueId, optOutId }, 0, { step: "feedback", cursor: null });
    return optOutId;
  },
});

export const revertVenueFeedback = internalMutation({
  args: {
    venueId: v.id("museums"),
    optOutId: v.id("optOuts"),
    cursor: cursorArg,
    revision: revisionArg,
  },
  returns: v.null(),
  handler: async (ctx, { venueId, optOutId, cursor, revision }) => {
    const target = { kind: "venue", venueId, optOutId } as const;
    const current = await rightsRevision(ctx, target, revision);
    if (current === null) return null;
    const page = await ctx.db
      .query("feedback")
      .withIndex("by_venueId", (q) => q.eq("venueId", venueId))
      .paginate(paging(cursor));
    let deleted = 0;
    for (const row of page.page) {
      deleted += await resetMultiView(ctx, row);
      await closeMultiView(ctx, row._id, "venue_opted_out");
    }
    await bumpCounter(ctx, "vectors", -deleted);
    await advanceRights(
      ctx,
      target,
      current,
      page.isDone ? { step: "linkedViews", cursor: null } : { step: "feedback", cursor: page.continueCursor },
    );
    return null;
  },
});

export const revertVenueLinkedViews = internalMutation({
  args: {
    venueId: v.id("museums"),
    optOutId: v.id("optOuts"),
    cursor: cursorArg,
    revision: revisionArg,
  },
  returns: v.null(),
  handler: async (ctx, { venueId, optOutId, cursor, revision }) => {
    const target = { kind: "venue", venueId, optOutId } as const;
    const current = await rightsRevision(ctx, target, revision);
    if (current === null) return null;
    const page = await ctx.db
      .query("scans")
      .withIndex("by_venueId", (q) => q.eq("venueId", venueId))
      .paginate(paging(cursor));
    for (const scan of page.page) await dropLinkedView(ctx, scan._id);
    await advanceRights(
      ctx,
      target,
      current,
      page.isDone ? { step: "objects", cursor: null } : { step: "linkedViews", cursor: page.continueCursor },
    );
    return null;
  },
});

export const revertVenueObjects = internalMutation({
  args: {
    venueId: v.id("museums"),
    optOutId: v.id("optOuts"),
    cursor: v.union(v.string(), v.null()),
    revision: revisionArg,
  },
  returns: v.null(),
  handler: async (ctx, { venueId, optOutId, cursor, revision }) => {
    const current = await rightsRevision(ctx, { kind: "venue", venueId, optOutId }, revision);
    if (current === null) return null;
    const page = await ctx.db
      .query("placements")
      .withIndex("by_venueId", (q) => q.eq("venueId", venueId))
      .paginate(paging(cursor));
    const objectIds: Id<"objects">[] = [];
    const proposalIds: Id<"placementProposals">[] = [];
    for (const placement of page.page) {
      const object = await ctx.db.get("objects", placement.objectId);
      if (object?.source === "user") objectIds.push(object._id);
      if (placement.proposalId) proposalIds.push(placement.proposalId);
    }
    await scheduleRightsObjects(
      ctx,
      { kind: "venue", venueId, optOutId },
      { cursor, revision: current },
      {
        objectIds: [...new Set(objectIds)],
        proposalIds: [...new Set(proposalIds)],
        next: page.isDone ? null : page.continueCursor,
      },
    );
    return null;
  },
});

export const applyTakedown = internalMutation({
  args: {
    target: v.union(
      v.object({ kind: v.literal("artwork"), artworkId: v.id("artworks") }),
      v.object({ kind: v.literal("object"), objectId: v.id("objects") }),
    ),
    requester: v.string(),
  },
  returns: v.id("takedowns"),
  handler: async (ctx, { target, requester }) => {
    const now = Date.now();
    if (target.kind === "object") {
      const { objectId } = target;
      const object = await ctx.db.get("objects", objectId);
      if (!object) throw new ConvexError({ code: "object_not_found" });
      const takedownId = await ctx.db.insert("takedowns", {
        target: { kind: "object", objectId, identityArtworkId: object.artworkId, venueId: object.ownerId },
        requester,
        receivedAt: now,
      });
      await beginRevert(ctx, object, `takedown: ${takedownId}`);
      await advanceRights(ctx, { kind: "object", takedownId }, 0, { step: "objects", cursor: null });
      return takedownId;
    }
    const artwork = await ctx.db.get("artworks", target.artworkId);
    if (!artwork) throw new ConvexError({ code: "artwork_not_found" });
    const takedownId = await ctx.db.insert("takedowns", {
      target: { kind: "artwork", artworkId: artwork._id },
      requester,
      receivedAt: now,
    });
    await clearDocent(ctx, artwork);
    await patchArtworkContent(ctx, artwork, { factSheet: undefined });
    // The hold keeps enrichment from regenerating the sheet; review.replaceFactSheet lifts it deliberately.
    await ctx.db.patch("artworks", artwork._id, {
      factSheetUpdatedAt: undefined,
      ...holdFactSheet(artwork, "takedown"),
    });
    await advanceRights(ctx, { kind: "artwork", artworkId: artwork._id, takedownId }, 0, {
      step: "objects",
      cursor: null,
    });
    return takedownId;
  },
});

export const revertArtworkObjects = internalMutation({
  args: {
    artworkId: v.id("artworks"),
    takedownId: v.id("takedowns"),
    cursor: v.union(v.string(), v.null()),
    revision: revisionArg,
  },
  returns: v.null(),
  handler: async (ctx, { artworkId, takedownId, cursor, revision }) => {
    const current = await rightsRevision(ctx, { kind: "artwork", artworkId, takedownId }, revision);
    if (current === null) return null;
    const page = await ctx.db
      .query("objects")
      .withIndex("by_artworkId", (q) => q.eq("artworkId", artworkId))
      .paginate(paging(cursor));
    await scheduleRightsObjects(
      ctx,
      { kind: "artwork", artworkId, takedownId },
      { cursor, revision: current },
      {
        objectIds: page.page.map((object) => object._id),
        proposalIds: [],
        next: page.isDone ? null : page.continueCursor,
      },
    );
    return null;
  },
});
