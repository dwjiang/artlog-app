import { ConvexError, v, type ObjectType } from "convex/values";

import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { backgroundClient, eachConcurrently } from "./exhibitionRefresh";
import { PICTURE_WAIT_MS } from "./exhibitions";
import { internalMutation } from "./functions";
import { isEnabled } from "./lib/flags";
import { reportBackendError, withErrorReporting } from "./lib/observability";
import { findShowImages } from "./lib/showImages";
import { isVenueOptedOut } from "./lib/venueOptOut";

// Shows per batch; at about two per museum, a batch's museums finish well inside its budget.
const PAGE_SIZE = 30;
const MUSEUM_READERS = 6;
// A site may ask for ten seconds between requests, so a batch can run out of time; shows left are looked up next run.
const BATCH_BUDGET_MS = 5 * 60 * 1000;
// By now a batch that kept to its budget is over; one still running is checked again as much later.
const BATCH_CHECK_MS = 2 * BATCH_BUDGET_MS;
// How Convex words the end of an action that asked too much of it, rather than one its own faults cut short.
const STOPPED_BY_WORK = /ran out of memory|timed out/;

const dueShow = v.object({ exhibitionId: v.id("exhibitions"), title: v.string(), sourceUrl: v.string() });

/** What a run still has to do: first the `alone` museums, each in a batch of its own, then the shows from `cursor`. */
const remaining = {
  asOf: v.number(),
  cursor: v.optional(v.string()),
  alone: v.optional(v.array(v.id("museums"))),
};
const batchArgs = { museumIds: v.array(v.id("museums")), ...remaining };

async function startBatch(ctx: MutationCtx, args: ObjectType<typeof batchArgs>) {
  const batchId = await ctx.scheduler.runAfter(0, internal.exhibitionImages.lookUpBatch, args);
  await ctx.scheduler.runAfter(BATCH_CHECK_MS, internal.exhibitionImages.checkBatch, { batchId, ...args });
}

async function continueRun(ctx: ActionCtx | MutationCtx, { asOf, cursor, alone = [] }: ObjectType<typeof remaining>) {
  if (cursor === undefined && alone.length === 0) return;
  await ctx.scheduler.runAfter(0, internal.exhibitionImages.lookUpDue, { asOf, cursor, alone });
}

/**
 * Looks up pictures for current shows never looked up, one batch of museums after another. Runs daily after the
 * listing refresh; shows whose pages were unavailable stay due for the next run.
 */
export const lookUpDue = internalMutation({
  args: { ...remaining, asOf: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { asOf = Date.now(), cursor, alone = [] }) => {
    if (!isEnabled("exhibitionRefresh")) return null;
    if (alone.length > 0) {
      await startBatch(ctx, { museumIds: alone.slice(0, 1), asOf, cursor, alone: alone.slice(1) });
      return null;
    }
    const { page, isDone, continueCursor } = await ctx.db
      .query("exhibitions")
      .withIndex("by_imageCheckedAt_finalEndAt", (q) => q.eq("imageCheckedAt", undefined).gte("finalEndAt", asOf))
      .paginate({ cursor: cursor ?? null, numItems: PAGE_SIZE });
    if (page.length === 0) return null;
    // A scheduled release runs at most once; a show whose release failed would stay hidden while its lookups fail.
    for (const show of page) {
      if (show.imagePending && show._creationTime + PICTURE_WAIT_MS <= asOf) {
        await ctx.db.patch("exhibitions", show._id, { imagePending: undefined });
      }
    }
    await startBatch(ctx, {
      museumIds: [...new Set(page.map((row) => row.museumId))],
      asOf,
      ...(isDone ? {} : { cursor: continueCursor }),
    });
    return null;
  },
});

function currentShows(ctx: QueryCtx, museumId: Id<"museums">, asOf: number) {
  return ctx.db
    .query("exhibitions")
    .withIndex("by_museum_finalEndAt", (q) => q.eq("museumId", museumId).gte("finalEndAt", asOf))
    .collect();
}

export const loadMuseum = internalQuery({
  args: { museumId: v.id("museums"), asOf: v.number() },
  returns: v.union(
    v.null(),
    v.object({
      website: v.string(),
      listingUrls: v.array(v.string()),
      checked: v.array(v.object({ sourceUrl: v.string(), imageUrl: v.optional(v.string()) })),
      due: v.array(dueShow),
    }),
  ),
  handler: async (ctx, { museumId, asOf }) => {
    if (!isEnabled("exhibitionRefresh")) return null;
    const museum = await ctx.db.get("museums", museumId);
    if (!museum?.website || (await isVenueOptedOut(ctx, museum))) return null;
    const current = await currentShows(ctx, museumId, asOf);
    const due = current.filter((show) => show.imageCheckedAt === undefined);
    if (due.length === 0) return null;
    const source = await ctx.db
      .query("exhibitionSources")
      .withIndex("by_museumId", (q) => q.eq("museumId", museumId))
      .unique();
    return {
      website: museum.website,
      listingUrls: source?.urls.map(({ url }) => url) ?? [],
      checked: current.flatMap((show) =>
        show.imageCheckedAt === undefined
          ? []
          : [{ sourceUrl: show.sourceUrl, ...(show.imageUrl === undefined ? {} : { imageUrl: show.imageUrl }) }],
      ),
      due: due.map((show) => ({ exhibitionId: show._id, title: show.title, sourceUrl: show.sourceUrl })),
    };
  },
});

async function lookUpMuseum(
  ctx: ActionCtx,
  follow: ReturnType<typeof backgroundClient>["follow"],
  museumId: Id<"museums">,
  deadline: number,
) {
  const checkedAt = Date.now();
  const museum = await ctx.runQuery(internal.exhibitionImages.loadMuseum, { museumId, asOf: checkedAt });
  if (!museum) return;
  const images = await findShowImages(follow, museum, deadline);
  const results = museum.due.flatMap(({ exhibitionId, sourceUrl }, index) => {
    const image = images[index];
    if (image === "unavailable") return [];
    return [{ exhibitionId, sourceUrl, ...(image === "none" ? {} : { imageUrl: image.imageUrl }) }];
  });
  if (results.length > 0) await ctx.runMutation(internal.exhibitionImages.recordImages, { checkedAt, results });
}

/**
 * Looks up a batch of museums, then starts the next. One batch at a time holds a single one of the deployment's few
 * scheduled-job slots, so other background work is not kept waiting.
 */
export const lookUpBatch = internalAction({
  args: batchArgs,
  returns: v.null(),
  handler: (ctx, { museumIds, ...next }) =>
    withErrorReporting("exhibitionImages.lookUpBatch", async () => {
      const deadline = Date.now() + BATCH_BUDGET_MS;
      const { follow } = backgroundClient(ctx);
      await eachConcurrently(museumIds, MUSEUM_READERS, async (museumId) => {
        try {
          await lookUpMuseum(ctx, follow, museumId, deadline);
        } catch (error) {
          // The other museums still get their pictures; this one's shows stay due for the next run.
          await reportBackendError(error, "exhibitionImages.lookUpMuseum");
        }
      });
      await continueRun(ctx, next);
      return null;
    }),
});

/**
 * Continues the run when a batch died: an action Convex stops, as when its memory runs out, runs no more code, not
 * even to start the next batch. The museums it left are looked up one at a time, so the one that stopped it costs the
 * others nothing. Shows of a museum that stops even a batch of its own cannot be looked up and are not tried again.
 */
export const checkBatch = internalMutation({
  args: { batchId: v.id("_scheduled_functions"), ...batchArgs },
  returns: v.null(),
  handler: async (ctx, { batchId, ...args }) => {
    const state = (await ctx.db.system.get("_scheduled_functions", batchId))?.state;
    if (state?.kind === "pending" || state?.kind === "inProgress") {
      await ctx.scheduler.runAfter(BATCH_CHECK_MS, internal.exhibitionImages.checkBatch, { batchId, ...args });
      return null;
    }
    if (state?.kind !== "failed") return null;
    await ctx.scheduler.runAfter(0, internal.exhibitionImages.reportDeadBatch, { museums: args.museumIds.length });
    const { museumIds, alone = [], ...run } = args;
    const now = Date.now();
    const left: Id<"museums">[] = [];
    for (const museumId of museumIds) {
      const due = (await currentShows(ctx, museumId, now)).filter((show) => show.imageCheckedAt === undefined);
      if (due.length === 0) continue;
      if (museumIds.length > 1) {
        left.push(museumId);
      } else if (STOPPED_BY_WORK.test(state.error)) {
        for (const show of due) {
          await ctx.db.patch("exhibitions", show._id, { imageCheckedAt: now, imagePending: undefined });
        }
      }
    }
    await continueRun(ctx, { ...run, alone: [...left, ...alone] });
    return null;
  },
});

export const reportDeadBatch = internalAction({
  args: { museums: v.number() },
  returns: v.null(),
  handler: async (_ctx, { museums }) => {
    await reportBackendError(new ConvexError({ code: "image_batch_died" }), "exhibitionImages.lookUpBatch", {
      diagnostics: { museums },
    });
    return null;
  },
});

/** Marks each show looked up, keeping a picture it already has unless the lookup found its own. */
export const recordImages = internalMutation({
  args: {
    checkedAt: v.number(),
    results: v.array(
      v.object({ exhibitionId: v.id("exhibitions"), sourceUrl: v.string(), imageUrl: v.optional(v.string()) }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { checkedAt, results }) => {
    for (const { exhibitionId, sourceUrl, imageUrl } of results) {
      const show = await ctx.db.get("exhibitions", exhibitionId);
      // A show the refresh cites from another page since, or checked by a later lookup, stays as it is.
      if (!show || show.sourceUrl !== sourceUrl || (show.imageCheckedAt ?? -1) >= checkedAt) continue;
      await ctx.db.patch("exhibitions", exhibitionId, {
        imageCheckedAt: checkedAt,
        imagePending: undefined,
        ...(imageUrl ? { imageUrl } : {}),
      });
    }
    return null;
  },
});
