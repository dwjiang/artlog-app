import { v } from "convex/values";

import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalQuery, query, type QueryCtx } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import { requireDevice } from "./lib/auth";
import { findMuseumPhoto, findMuseumPhotos, type MuseumPhoto } from "./lib/museumPhotos";
import { reportBackendError, withErrorReporting } from "./lib/observability";
import { isVenueOptedOut } from "./lib/venueOptOut";
import schema from "./schema";

// A lookup still pending after this long is taken to have failed, so the next view asks again.
const LOOKUP_TIMEOUT_MS = 10 * 60 * 1000;
// One of Commons' standard thumbnail widths, as the catalog's page-wide pictures use.
const PHOTO_WIDTH = 1280;
const BACKFILL_PAGE = 50;
// Every attempt and the waits between them fit inside `LOOKUP_TIMEOUT_MS`.
const ATTEMPTS = 3;
const RETRY_MS = 60 * 1000;

const photoView = v.object({
  imageUrl: v.string(),
  pageUrl: v.string(),
  author: v.optional(v.string()),
  license: v.optional(v.string()),
});
const checkedPhoto = schema.tables.museumPhotos.validator.pick("venueId", "wikidataId", "file", "author", "license");
const backfillProgress = v.object({ scanned: v.number(), photos: v.number() });

async function venueRow(ctx: Pick<QueryCtx, "db">, venueId: Id<"museums">) {
  return ctx.db
    .query("museumPhotos")
    .withIndex("by_venue", (q) => q.eq("venueId", venueId))
    .unique();
}

async function lookupId(ctx: QueryCtx, venue: Doc<"museums">): Promise<string | undefined> {
  return (await isVenueOptedOut(ctx, venue)) ? undefined : venue.wikidataId;
}

/** Whether a finished check answers for the museum's lookup now: one without a photo only for the item it looked up. */
function checkedFor(row: Doc<"museumPhotos"> | null, wikidataId: string | undefined): boolean {
  return row?.checkedAt !== undefined && (row.file !== undefined || row.wikidataId === wikidataId);
}

function pendingFor(row: Doc<"museumPhotos">, wikidataId: string | undefined, now: number) {
  return (
    wikidataId !== undefined
    && row.wikidataId === wikidataId
    && row.checkedAt === undefined
    && now - row.requestedAt < LOOKUP_TIMEOUT_MS
  );
}

async function pendingRequest(
  ctx: QueryCtx,
  row: Doc<"museumPhotos"> | null,
  wikidataId: string | undefined,
  now: number,
) {
  if (!row || !pendingFor(row, wikidataId, now)) return null;
  const venue = await ctx.db.get("museums", row.venueId);
  return venue && (await lookupId(ctx, venue)) === wikidataId ? row.requestedAt : null;
}

/** The museum's photo and its credit. `checked` is false until its lookup has finished; then `request` is a no-op. */
export const forVenue = query({
  args: { venueId: v.string() },
  returns: v.object({ photo: v.union(photoView, v.null()), checked: v.boolean() }),
  handler: async (ctx, { venueId: rawVenueId }) => {
    await requireDevice(ctx);
    const venueId = ctx.db.normalizeId("museums", rawVenueId);
    const venue = venueId && (await ctx.db.get("museums", venueId));
    if (!venue) return { photo: null, checked: true };
    const row = await venueRow(ctx, venue._id);
    const optedOut = await isVenueOptedOut(ctx, venue);
    const checked = checkedFor(row, optedOut ? undefined : venue.wikidataId);
    if (!row?.file || optedOut) return { photo: null, checked };
    const file = encodeURIComponent(row.file);
    return {
      photo: {
        imageUrl: `https://commons.wikimedia.org/wiki/Special:Redirect/file/${file}?width=${PHOTO_WIDTH}`,
        pageUrl: `https://commons.wikimedia.org/wiki/File:${file}`,
        author: row.author,
        license: row.license,
      },
      checked,
    };
  },
});

/** Starts the museum's photo lookup unless one has finished or is under way. */
export const request = mutation({
  args: { venueId: v.string() },
  returns: v.null(),
  handler: async (ctx, { venueId: rawVenueId }) => {
    await requireDevice(ctx);
    const venueId = ctx.db.normalizeId("museums", rawVenueId);
    const venue = venueId && (await ctx.db.get("museums", venueId));
    if (!venue) return null;
    const row = await venueRow(ctx, venue._id);
    const wikidataId = await lookupId(ctx, venue);
    const now = Date.now();
    if (checkedFor(row, wikidataId) || (row && pendingFor(row, wikidataId, now))) return null;
    const fields = { requestedAt: now, checkedAt: wikidataId ? undefined : now, wikidataId };
    if (row) await ctx.db.patch("museumPhotos", row._id, fields);
    else await ctx.db.insert("museumPhotos", { venueId: venue._id, ...fields });
    if (wikidataId) {
      await ctx.scheduler.runAfter(0, internal.museumPhotos.lookUp, {
        venueId: venue._id,
        wikidataId,
        requestedAt: now,
      });
    }
    return null;
  },
});

export const pendingLookup = internalQuery({
  args: { venueId: v.id("museums"), wikidataId: v.string(), now: v.number() },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, { venueId, wikidataId, now }) =>
    pendingRequest(ctx, await venueRow(ctx, venueId), wikidataId, now),
});

export const lookUp = internalAction({
  args: {
    venueId: v.id("museums"),
    wikidataId: v.string(),
    requestedAt: v.optional(v.number()),
    attempt: v.optional(v.number()),
  },
  returns: v.null(),
  handler: (ctx, { venueId, wikidataId, requestedAt: original, attempt = 1 }) =>
    withErrorReporting("museumPhotos.lookUp", async () => {
      const requestedAt = await ctx.runQuery(internal.museumPhotos.pendingLookup, {
        venueId,
        wikidataId,
        now: Date.now(),
      });
      if (requestedAt === null || (original !== undefined && requestedAt !== original)) return null;
      let photo: MuseumPhoto | null;
      try {
        photo = await findMuseumPhoto(wikidataId);
      } catch (error) {
        // A failed lookup stays pending, so a view after the timeout asks again.
        if (attempt >= ATTEMPTS) throw error;
        // Wikidata refuses bursts, and a list of new museums asks for all of them at once, so the retries spread out.
        await ctx.scheduler.runAfter(RETRY_MS * (attempt + Math.random()), internal.museumPhotos.lookUp, {
          venueId,
          wikidataId,
          requestedAt,
          attempt: attempt + 1,
        });
        return null;
      }
      await ctx.runMutation(internal.museumPhotos.record, { photos: [{ venueId, wikidataId, requestedAt, ...photo }] });
      return null;
    }),
});

export const record = internalMutation({
  args: { photos: v.array(checkedPhoto.extend({ requestedAt: v.optional(v.number()) })) },
  returns: v.null(),
  handler: async (ctx, { photos }) => {
    const now = Date.now();
    for (const { venueId, wikidataId, requestedAt, file, author, license } of photos) {
      const row = await venueRow(ctx, venueId);
      // A backfill can finish or the museum can change while a first-view lookup is fetching.
      if (requestedAt !== undefined && requestedAt !== (await pendingRequest(ctx, row, wikidataId, now))) continue;
      const fields = { checkedAt: now, wikidataId, file, author, license };
      if (row) await ctx.db.patch("museumPhotos", row._id, fields);
      else await ctx.db.insert("museumPhotos", { venueId, requestedAt: now, ...fields });
    }
    return null;
  },
});

/** One page of museums in ID order, as the unchecked ones to look up and those with nothing to look up. */
export const backfillPage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()), numItems: v.number() },
  returns: v.object({
    lookups: v.array(v.object({ venueId: v.id("museums"), wikidataId: v.string() })),
    nothingToLookUp: v.array(v.id("museums")),
    scanned: v.number(),
    cursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx, { cursor, numItems }) => {
    const page = await ctx.db.query("museums").paginate({ cursor, numItems });
    const lookups = [];
    const nothingToLookUp = [];
    for (const venue of page.page) {
      const wikidataId = await lookupId(ctx, venue);
      if (checkedFor(await venueRow(ctx, venue._id), wikidataId)) continue;
      if (wikidataId) lookups.push({ venueId: venue._id, wikidataId });
      else nothingToLookUp.push(venue._id);
    }
    return { lookups, nothingToLookUp, scanned: page.page.length, cursor: page.continueCursor, isDone: page.isDone };
  },
});

/**
 * Looks up the photo of every museum not yet checked, a page at a time, so no one waits on a first-view lookup.
 * Reruns skip checked museums. `limit` caps how many museums a pilot run scans. A page whose lookups fail three times
 * is skipped; its museums are looked up when first viewed.
 */
export const backfill = internalAction({
  args: {
    cursor: v.union(v.string(), v.null()),
    limit: v.optional(v.number()),
    attempt: v.optional(v.number()),
    progress: v.optional(backfillProgress),
  },
  returns: v.null(),
  handler: async (ctx, { cursor, limit, attempt = 1, progress = { scanned: 0, photos: 0 } }) => {
    const page = await ctx.runQuery(internal.museumPhotos.backfillPage, {
      cursor,
      numItems: Math.min(BACKFILL_PAGE, limit ?? BACKFILL_PAGE),
    });
    let found: Map<string, MuseumPhoto | null> | undefined;
    try {
      found = await findMuseumPhotos(page.lookups.map((lookup) => lookup.wikidataId));
    } catch (error) {
      if (attempt < ATTEMPTS) {
        await ctx.scheduler.runAfter(RETRY_MS, internal.museumPhotos.backfill, {
          cursor,
          limit,
          attempt: attempt + 1,
          progress,
        });
        return null;
      }
      await reportBackendError(error, "museumPhotos.backfill");
    }
    const photos = [
      ...(found
        ? page.lookups.map(({ venueId, wikidataId }) => ({ venueId, wikidataId, ...found.get(wikidataId) }))
        : []),
      ...page.nothingToLookUp.map((venueId) => ({ venueId })),
    ];
    await ctx.runMutation(internal.museumPhotos.record, { photos });
    const next = {
      scanned: progress.scanned + page.scanned,
      photos: progress.photos + page.lookups.filter(({ wikidataId }) => found?.get(wikidataId)).length,
    };
    const remaining = limit === undefined ? undefined : limit - page.scanned;
    if (page.isDone || remaining === 0) {
      console.log("Museum photo backfill finished", next);
      return null;
    }
    console.log("Museum photo backfill page", next);
    await ctx.scheduler.runAfter(0, internal.museumPhotos.backfill, {
      cursor: page.cursor,
      limit: remaining,
      progress: next,
    });
    return null;
  },
});
