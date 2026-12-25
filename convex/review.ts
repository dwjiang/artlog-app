import { ConvexError, v } from "convex/values";

import { internal } from "./_generated/api";
import { internalAction, internalQuery } from "./_generated/server";
import { clearDocent, holdFactSheet } from "./docent";
import { internalMutation } from "./functions";
import { patchArtworkContent, readArtworkContent } from "./lib/artworkContent";
import { clearNarration } from "./lib/narrationEvidence";
import { withErrorReporting } from "./lib/observability";
import { r2 } from "./lib/r2";
import { researchConflict, factSheetEntry, factSheetHoldCause } from "./lib/validators";
import { deleteVisitComment } from "./lib/visitReactions";
import { deactivateWallItem } from "./lib/wallItems";
import schema from "./schema";

const MAX_ROWS = 100;
const REVIEW_PAGE_BYTES = 1024 * 1024;
const cursorArg = v.union(v.string(), v.null());

const contributionFields = schema.tables.contributions.validator.fields;
// Vectors and descriptors stay out of the listing; the dashboard reads JSON.
const contributionReview = v.object({
  _id: v.id("contributions"),
  deviceId: contributionFields.deviceId,
  venueId: contributionFields.venueId,
  scanId: contributionFields.scanId,
  fields: contributionFields.fields,
  evidence: contributionFields.evidence,
  wikidataId: contributionFields.wikidataId,
  status: contributionFields.status,
  rejectedReason: contributionFields.rejectedReason,
  indexedObjectId: contributionFields.indexedObjectId,
  cropWithdrawn: v.boolean(),
  _creationTime: v.number(),
});

// Flagged works and agreed proposals land in a review queue read from the dashboard, e.g.
// `npx convex run review:listFlaggedObjects`.
export const listFlaggedObjects = internalQuery({
  args: {},
  returns: v.array(schema.doc("objects")),
  handler: async (ctx) => {
    const states = await ctx.db
      .query("objectContributionState")
      .withIndex("by_flaggedForReview", (q) => q.eq("flaggedForReview", true))
      .order("desc")
      .take(MAX_ROWS);
    const objects = await Promise.all(states.map((state) => ctx.db.get("objects", state.objectId)));
    return objects.filter((object) => object !== null);
  },
});

export const listContributions = internalQuery({
  args: {
    status: v.optional(contributionFields.status),
    cursor: v.optional(cursorArg),
  },
  returns: v.object({ rows: v.array(contributionReview), cursor: cursorArg }),
  handler: async (ctx, { status, cursor }) => {
    const page = await ctx.db
      .query("contributions")
      .withIndex("by_status", (q) => q.eq("status", status ?? "tentative"))
      .order("desc")
      .paginate({
        cursor: cursor ?? null,
        numItems: MAX_ROWS,
        maximumBytesRead: REVIEW_PAGE_BYTES,
      });
    return {
      rows: page.page.map((row) => ({
        _id: row._id,
        deviceId: row.deviceId,
        venueId: row.venueId,
        scanId: row.scanId,
        fields: row.fields,
        evidence: row.evidence,
        wikidataId: row.wikidataId,
        status: row.status,
        rejectedReason: row.rejectedReason,
        indexedObjectId: row.indexedObjectId,
        // Data deletion withdraws only the crop and keeps the row tentative; it no longer backs an entry.
        cropWithdrawn: row.status === "tentative" && row.cropStorageId === undefined,
        _creationTime: row._creationTime,
      })),
      cursor: page.isDone ? null : page.continueCursor,
    };
  },
});

export const listProposalsReady = internalQuery({
  args: {},
  returns: v.array(schema.doc("placementProposals")),
  handler: (ctx) =>
    ctx.db
      .query("placementProposals")
      .withIndex("by_status_readyForReview", (q) => q.eq("status", "pending").eq("readyForReview", true))
      .order("desc")
      .take(MAX_ROWS),
});

// Dashboard query: `npx convex run review:listFeedback`.
export const listFeedback = internalQuery({
  args: {},
  returns: v.array(schema.doc("appFeedback")),
  handler: (ctx) => ctx.db.query("appFeedback").order("desc").take(MAX_ROWS),
});

// Dashboard query: `npx convex run review:listCorrections`.
export const listCorrections = internalQuery({
  args: {
    status: v.optional(v.union(v.literal("open"), v.literal("resolved"))),
  },
  returns: v.array(schema.doc("factCorrections")),
  handler: (ctx, { status }) =>
    ctx.db
      .query("factCorrections")
      .withIndex("by_status", (q) => q.eq("status", status ?? "open"))
      .order("desc")
      .take(MAX_ROWS),
});

// Accepting hides the artwork's story and audio guide until replaceFactSheet; dismissing leaves the artwork alone.
export const decideCorrection = internalMutation({
  args: {
    correctionId: v.id("factCorrections"),
    decision: v.union(v.literal("accept"), v.literal("dismiss")),
  },
  returns: v.null(),
  handler: async (ctx, { correctionId, decision }) => {
    const correction = await ctx.db.get("factCorrections", correctionId);
    if (!correction) throw new ConvexError({ code: "not_found" });
    if (correction.status === "resolved") throw new ConvexError({ code: "conflict" });
    await ctx.db.patch("factCorrections", correctionId, { status: "resolved" });
    const artwork = decision === "accept" ? await ctx.db.get("artworks", correction.artworkId) : null;
    if (artwork) {
      await ctx.db.patch("artworks", artwork._id, holdFactSheet(artwork, "correction"));
      await clearDocent(ctx, artwork);
    }
    return null;
  },
});

// Only a deliberate review may replace a disputed sheet and resume automatic generation. It lifts every cause of a
// hold, takedowns and report removals included.
export const replaceFactSheet = internalMutation({
  args: {
    artworkId: v.id("artworks"),
    factSheet: v.array(factSheetEntry),
    correctionIds: v.array(v.id("factCorrections")),
  },
  returns: v.null(),
  handler: async (ctx, { artworkId, factSheet, correctionIds }) => {
    if (correctionIds.length > MAX_ROWS) {
      throw new ConvexError({ code: "too_many_corrections" });
    }
    const artwork = await ctx.db.get("artworks", artworkId);
    if (!artwork) throw new ConvexError({ code: "artwork_not_found" });
    for (const correctionId of new Set(correctionIds)) {
      const correction = await ctx.db.get("factCorrections", correctionId);
      if (!correction || correction.artworkId !== artworkId) {
        throw new ConvexError({ code: "invalid_correction" });
      }
      await ctx.db.patch("factCorrections", correctionId, { status: "resolved" });
    }
    await clearDocent(ctx, artwork);
    await patchArtworkContent(ctx, artwork, { factSheet, researchConflicts: undefined });
    await ctx.db.patch("artworks", artworkId, {
      factSheetUpdatedAt: Date.now(),
      factSheetNeedsReview: undefined,
      factSheetHoldCauses: undefined,
    });
    return null;
  },
});

const reportFields = schema.tables.reports.validator.fields;
const reportSummary = v.object({
  reportId: v.id("reports"),
  target: reportFields.target,
  reason: reportFields.reason,
  _creationTime: v.number(),
  status: reportFields.status,
  review: reportFields.review,
});
export const listReports = internalQuery({
  args: {
    status: v.optional(reportFields.status),
    cursor: v.optional(cursorArg),
  },
  returns: v.object({ rows: v.array(reportSummary), cursor: cursorArg }),
  handler: async (ctx, { status, cursor }) => {
    if (cursor && cursor.length > 8192) {
      throw new ConvexError({ code: "invalid_pagination" });
    }
    const result = await ctx.db
      .query("reports")
      .withIndex("by_status", (q) => q.eq("status", status ?? "open"))
      .order("desc")
      .paginate({
        cursor: cursor ?? null,
        numItems: MAX_ROWS,
        maximumBytesRead: REVIEW_PAGE_BYTES,
      });
    return {
      rows: result.page.map((report) => ({
        reportId: report._id,
        target: report.target,
        reason: report.reason,
        _creationTime: report._creationTime,
        status: report.status,
        review: report.review,
      })),
      cursor: result.isDone ? null : result.continueCursor,
    };
  },
});
export const getReport = internalQuery({
  args: { reportId: v.id("reports") },
  returns: v.union(schema.doc("reports"), v.null()),
  handler: (ctx, { reportId }) => ctx.db.get("reports", reportId),
});
export const decideReport = internalMutation({
  args: {
    reportId: v.id("reports"),
    operator: v.string(),
    decision: v.union(v.literal("dismiss"), v.literal("remove")),
    reason: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, { reportId, operator, decision, reason }) => {
    if (!operator.trim() || operator.length > 120 || !reason.trim() || reason.length > 2000) {
      throw new ConvexError({ code: "invalid_report" });
    }
    const report = await ctx.db.get("reports", reportId);
    if (!report) throw new ConvexError({ code: "not_found" });
    if (report.status === "resolved") {
      if (
        report.review?.operator === operator
        && report.review.decision === decision
        && report.review.reason === reason
      ) {
        return null;
      }
      throw new ConvexError({ code: "conflict" });
    }
    const now = Date.now();
    const removal = { reportId, removedAt: now };
    if (decision === "remove") {
      const { target } = report;
      if (target.kind === "profile") {
        const profile = await ctx.db.get("profiles", target.profileId);
        if (profile && !profile.removal) {
          await ctx.db.patch("profiles", profile._id, {
            active: false,
            removal,
            publishedWallCount: 0,
            updatedAt: now,
          });
          const wall = await ctx.db
            .query("walls")
            .withIndex("by_profileId", (q) => q.eq("profileId", profile._id))
            .unique();
          if (wall) {
            await ctx.db.patch("walls", wall._id, {
              layoutRevision: wall.layoutRevision + 1,
            });
          }
        }
      } else if (target.kind === "wallItem") {
        const item = await ctx.db.get("wallItems", target.itemId);
        if (item && !item.removal) {
          await deactivateWallItem(ctx, item, removal);
        }
      } else if (target.kind === "sharedVisit") {
        const publication = await ctx.db
          .query("sharedVisits")
          .withIndex("by_postId", (q) => q.eq("postId", target.postId))
          .unique();
        if (publication && !publication.removal) {
          await ctx.db.patch("sharedVisits", publication._id, {
            status: "private",
            removal,
            publicationRevision: publication.publicationRevision + 1,
            updatedAt: now,
          });
        }
      } else if (target.kind === "comment") {
        // The report's evidence keeps the comment's text after the row is gone.
        const comment = await ctx.db.get("visitComments", target.commentId);
        if (comment) await deleteVisitComment(ctx, comment);
      } else if (target.kind === "scanDocent") {
        // Removal leaves the owner's scan without prose and ends a run in flight, whose writes need its claim;
        // re-confirming changed details can write new prose.
        const scan = await ctx.db.get("scans", target.scanId);
        if (scan?.confirmed) {
          await ctx.db.patch("scans", scan._id, {
            confirmed: {
              ...scan.confirmed,
              docent: undefined,
              factSheet: undefined,
              docentUnavailable: true,
              docentClaimedAt: undefined,
            },
          });
        }
      } else {
        // Generated text and audio come from the artwork's research: holding it for review hides both
        // until replaceFactSheet lifts the hold.
        const artwork = await ctx.db.get("artworks", target.artworkId);
        if (artwork) {
          await ctx.db.patch("artworks", artwork._id, holdFactSheet(artwork, "report"));
          if (!artwork.factSheetNeedsReview) await clearDocent(ctx, artwork);
        }
        await clearNarration(ctx, target.artworkId);
      }
    }
    await ctx.db.patch("reports", reportId, {
      status: "resolved",
      review: { operator, decision, reason, reviewedAt: now },
    });
    return null;
  },
});

// Operator-only access to retained recordings, including audio removed from public playback.
export const reportAudio = internalAction({
  args: { reportId: v.id("reports") },
  returns: v.array(v.string()),
  handler: (ctx, { reportId }): Promise<string[]> =>
    withErrorReporting("review.reportAudio", async () => {
      const report = await ctx.runQuery(internal.review.getReport, { reportId });
      if (report?.evidence.kind !== "audio") throw new ConvexError({ code: "not_found" });
      return Promise.all(report.evidence.fileIds.map((id) => r2.downloadUrl(id)));
    }),
});

export const listResearchConflicts = internalQuery({
  args: { cursor: v.optional(cursorArg) },
  returns: v.object({
    rows: v.array(
      v.object({
        artworkId: v.id("artworks"),
        title: v.string(),
        artist: v.string(),
        conflicts: v.array(researchConflict),
      }),
    ),
    cursor: cursorArg,
  }),
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db
      .query("artworks")
      .withIndex("by_factSheetNeedsReview", (q) => q.eq("factSheetNeedsReview", true))
      .paginate({ cursor: cursor ?? null, numItems: MAX_ROWS, maximumBytesRead: REVIEW_PAGE_BYTES });
    const rows = await Promise.all(
      page.page.map(async (artwork) => ({
        artworkId: artwork._id,
        title: artwork.title,
        artist: artwork.artist,
        conflicts: (await readArtworkContent(ctx, artwork))?.researchConflicts ?? [],
      })),
    );
    return {
      rows: rows.filter((row) => row.conflicts.length),
      cursor: page.isDone ? null : page.continueCursor,
    };
  },
});

// Every held artwork, whatever holds it: `npx convex run review:listFactSheetHolds`. Pass the cursor back until it is
// null. Holds set before causes were recorded list none.
export const listFactSheetHolds = internalQuery({
  args: { cursor: v.optional(cursorArg) },
  returns: v.object({
    rows: v.array(
      v.object({
        artworkId: v.id("artworks"),
        title: v.string(),
        artist: v.string(),
        causes: v.array(factSheetHoldCause),
      }),
    ),
    cursor: cursorArg,
  }),
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db
      .query("artworks")
      .withIndex("by_factSheetNeedsReview", (q) => q.eq("factSheetNeedsReview", true))
      .paginate({ cursor: cursor ?? null, numItems: MAX_ROWS, maximumBytesRead: REVIEW_PAGE_BYTES });
    return {
      rows: page.page.map((artwork) => ({
        artworkId: artwork._id,
        title: artwork.title,
        artist: artwork.artist,
        causes: artwork.factSheetHoldCauses ?? [],
      })),
      cursor: page.isDone ? null : page.continueCursor,
    };
  },
});
