import tzLookup from "@photostructure/tz-lookup";
import { paginationOptsValidator } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import moment from "moment-timezone";

import { stableStringify } from "../shared/attestation/stable-stringify";
import { catalogSearchText, normalizeText } from "../shared/catalog/text";
import { exhibitionDescription } from "../shared/exhibitions/description";
import { isCalendarDate, isTimeZone, isTimestamp, utf8Bytes } from "../shared/journal/limits";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internalMutation } from "./functions";
import { firstRunsOverlap, titleKey } from "./lib/exhibitionListings";
import {
  exhibitionBatchResult,
  exhibitionExport,
  exhibitionImport,
  exhibitionCategory,
  exhibitionViewingPeriod,
  exploreRegion,
  exploreRegionCatalog,
} from "./lib/exhibitionValidators";
import { listedInDiscovery } from "./lib/museumDiscovery";
import { withErrorReporting } from "./lib/observability";
import { isVenueOptedOut } from "./lib/venueOptOut";
import { latestChangeVersion } from "./venueChanges";

const batchArgs = { records: v.array(exhibitionImport) };
const MAX_BATCH_SIZE = 100;
const MAX_PAGE_SIZE = 100;
// Explore loads a region's current shows in one read, which the phone sorts by distance. Each show's museum costs up to
// two index reads (the museum and its opt-out), so this many shows stay within a query's 4,096 reads even when no two
// share a museum; a busier region needs a narrower one.
const MAX_REGION_EXHIBITIONS = 2000;
// Saved museums load in batches with their current shows, so a batch stays well within one query's reads.
const MAX_MUSEUM_BATCH = 20;
const MAX_MUSEUM_EXHIBITIONS = 100;
// Each change costs two reads, so catching up never reads much more than asking about a country's museums one by one.
const MAX_LISTING_CHANGES = 500;
// Closed shows stay in the search index, so a search reads past them to find current ones.
const SEARCH_SCAN = 100;
const SEARCH_RESULTS = 5;
const BACKFILL_PAGE = 200;
// A new show waits for the daily picture lookup, two hours after the listing reads begin; one unchecked by then is
// listed without a picture.
export const PICTURE_WAIT_MS = 2 * 60 * 60 * 1000;

function invalidMetadata(): never {
  throw new ConvexError({ code: "invalid_import_file", reason: "exhibition_metadata" });
}

function httpsUrl(value: string): URL {
  if (value.length > 4096 || value.trim() !== value) invalidMetadata();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    invalidMetadata();
  }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password) invalidMetadata();
  return url;
}

function venueHost(venue: Doc<"museums">): string {
  if (!venue.website) invalidMetadata();
  try {
    const url = new URL(venue.website);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || !url.hostname) {
      invalidMetadata();
    }
    return url.hostname.replace(/^www\./, "");
  } catch {
    invalidMetadata();
  }
}

type VerifiedRecord = Omit<Infer<typeof exhibitionImport>, "venueKey">;

function checkRecord(record: VerifiedRecord, venue: Doc<"museums">): number {
  if (
    !titleKey(record.title)
    || record.title.trim() !== record.title
    || record.title.length > 1000
    || !/^[0-9a-f]{64}$/.test(record.sourceSha256)
    || !isTimestamp(record.checkedAt)
    || record.checkedAt > Date.now() + 60000
    || (record.imageCheckedAt !== undefined
      && (!isTimestamp(record.imageCheckedAt) || record.imageCheckedAt > Date.now() + 60000))
    || !isTimeZone(record.timeZone)
    || record.timeZone !== tzLookup(venue.lat, venue.lng)
    || record.viewingPeriods.length === 0
    || record.viewingPeriods.length > 20
    || (record.description !== undefined && exhibitionDescription(record.description) !== record.description)
  ) {
    invalidMetadata();
  }
  const host = venueHost(venue);
  const sourceHost = httpsUrl(record.sourceUrl).hostname.replace(/^www\./, "");
  // Preview images often live on a CDN, so only the scheme and form are checked.
  if (record.imageUrl !== undefined) httpsUrl(record.imageUrl);
  if (sourceHost !== host && !sourceHost.endsWith(`.${host}`)) invalidMetadata();
  let previousEnd: string | undefined;
  for (const period of record.viewingPeriods) {
    if (
      !isCalendarDate(period.endDate)
      || (period.startDate !== null && (!isCalendarDate(period.startDate) || period.startDate > period.endDate))
      || (previousEnd !== undefined && (period.startDate === null || period.startDate <= previousEnd))
    ) {
      invalidMetadata();
    }
    previousEnd = period.endDate;
  }
  return exhibitionClosingTime(previousEnd!, record.timeZone);
}

export function exhibitionClosingTime(endDate: string, timeZone: string): number {
  const end = moment.tz(endDate, "YYYY-MM-DD", true, timeZone);
  if (!end.isValid()) invalidMetadata();
  return end.endOf("day").valueOf();
}

function checkVenueKeys(venueKeys: string[]) {
  if (venueKeys.length > MAX_BATCH_SIZE) throw new ConvexError({ code: "batch_too_large" });
  if (venueKeys.some((key) => !key.trim() || key.length > 300)) invalidMetadata();
  if (new Set(venueKeys).size !== venueKeys.length) throw new ConvexError({ code: "duplicate_entry" });
}

function venueByKey(ctx: QueryCtx, venueKey: string) {
  return ctx.db
    .query("museums")
    .withIndex("by_key", (q) => q.eq("key", venueKey))
    .unique();
}

async function requireVenue(ctx: QueryCtx, venueKey: string) {
  const venue = await venueByKey(ctx, venueKey);
  if (!venue) throw new ConvexError({ code: "not_found" });
  return venue;
}

function exportRow(row: Doc<"exhibitions">, venueKey: string): Infer<typeof exhibitionExport> {
  const {
    _id,
    _creationTime,
    titleKey: _titleKey,
    imagePending: _imagePending,
    searchText: _searchText,
    ...fields
  } = row;
  return { exhibitionId: _id, venueKey, ...fields };
}

function pagination(options: { numItems: number; cursor: string | null }) {
  if (!Number.isSafeInteger(options.numItems) || options.numItems < 1) invalidMetadata();
  return { ...options, numItems: Math.min(options.numItems, MAX_PAGE_SIZE) };
}

export const commitBatch = internalMutation({
  args: batchArgs,
  returns: exhibitionBatchResult,
  handler: async (ctx, { records }) => {
    if (records.length > MAX_BATCH_SIZE || utf8Bytes(records) > 250000) {
      throw new ConvexError({ code: "batch_too_large" });
    }
    if (new Set(records.map((record) => `${record.venueKey}\n${titleKey(record.title)}`)).size !== records.length) {
      throw new ConvexError({ code: "duplicate_entry", reason: "exhibition_title" });
    }
    const result = { inserted: 0, updated: 0, unchanged: 0 };
    for (const { venueKey, ...record } of records) {
      if (!venueKey.trim() || venueKey.length > 300) invalidMetadata();
      const museum = await requireVenue(ctx, venueKey);
      if (await isVenueOptedOut(ctx, museum)) throw new ConvexError({ code: "venue_opted_out" });
      result[await saveExhibition(ctx, museum, record, "import")] += 1;
    }
    return result;
  },
});

function byMuseumTitle(ctx: QueryCtx, museumId: Id<"museums">, key: string) {
  return ctx.db
    .query("exhibitions")
    .withIndex("by_museum_title", (q) => q.eq("museumId", museumId).eq("titleKey", key))
    .unique();
}

function existingDescription(show: Doc<"exhibitions"> | null, periods: VerifiedRecord["viewingPeriods"]) {
  return show?.description !== undefined && firstRunsOverlap(show.viewingPeriods, periods)
    ? show.description
    : undefined;
}

// Extensions may first appear after the stored closing date, when the show is no longer in the current catalog.
export const describedTitles = internalQuery({
  args: {
    museumId: v.id("museums"),
    shows: v.array(v.object({ title: v.string(), viewingPeriods: v.array(exhibitionViewingPeriod) })),
  },
  returns: v.array(v.string()),
  handler: async (ctx, { museumId, shows }) => {
    const described: string[] = [];
    for (const { title, viewingPeriods } of shows) {
      const existing = await byMuseumTitle(ctx, museumId, titleKey(title));
      if (existingDescription(existing, viewingPeriods) !== undefined) described.push(title);
    }
    return described;
  },
});

/** Stores one verified show, keyed by its museum and title. Every check runs before anything is written. */
export async function saveExhibition(
  ctx: MutationCtx,
  museum: Doc<"museums">,
  record: VerifiedRecord,
  source: "import" | "refresh",
): Promise<"inserted" | "updated" | "unchanged"> {
  const finalEndAt = checkRecord(record, museum);
  const saved = {
    ...record,
    museumId: museum._id,
    region: museum.region,
    titleKey: titleKey(record.title),
    finalEndAt,
  };
  // Derived from the title, so it stays out of the evidence comparisons below.
  const searchText = normalizeText(record.title);
  const existing = await byMuseumTitle(ctx, museum._id, saved.titleKey);
  if (!existing) {
    const imagePending = record.imageCheckedAt === undefined;
    const exhibitionId = await ctx.db.insert("exhibitions", {
      ...saved,
      searchText,
      ...(imagePending ? { imagePending: true as const } : {}),
    });
    if (imagePending) {
      await ctx.scheduler.runAfter(PICTURE_WAIT_MS, internal.exhibitions.publishAfterImageWait, { exhibitionId });
    }
    return "inserted";
  }
  const { _id, _creationTime, imagePending, searchText: storedSearchText, ...prior } = existing;
  const {
    imageUrl: priorImage,
    imageCheckedAt: priorImageAt,
    category: priorCategory,
    description: _priorDescription,
    ...priorEvidence
  } = prior;
  const { imageUrl, imageCheckedAt, category, description, ...evidence } = saved;
  if (existing.checkedAt > record.checkedAt) {
    throw new ConvexError({ code: "conflict", reason: "stale_exhibition" });
  }
  if (existing.checkedAt === record.checkedAt && stableStringify(priorEvidence) !== stableStringify(evidence)) {
    throw new ConvexError({ code: "conflict", reason: "timestamp_collision" });
  }
  if (category === undefined && priorCategory !== undefined) saved.category = priorCategory;
  // A backfill can land while the model is running. Only an explicit import may replace that description.
  if (source === "refresh" || description === undefined) {
    const priorDescription = existingDescription(existing, record.viewingPeriods);
    if (priorDescription !== undefined) saved.description = priorDescription;
  }
  if (imageUrl === undefined && imageCheckedAt === undefined) {
    // A metadata-only import must not erase a separately checked image. A show cited from another page keeps its
    // picture until the picture lookup has read that page, and so does an open show whose dates may be the next
    // edition's. A new edition found after the show closed needs a picture of its own.
    const sameRun = firstRunsOverlap(existing.viewingPeriods, record.viewingPeriods);
    const stillOpen = existing.finalEndAt >= record.checkedAt;
    if (priorImage !== undefined && (sameRun || stillOpen)) saved.imageUrl = priorImage;
    if (priorImageAt !== undefined && sameRun && existing.sourceUrl === record.sourceUrl) {
      saved.imageCheckedAt = priorImageAt;
    }
  } else if (imageUrl !== priorImage || imageCheckedAt !== priorImageAt) {
    const nextAt = imageCheckedAt ?? record.checkedAt;
    const previousAt = priorImageAt ?? (priorImage === undefined ? -1 : existing.checkedAt);
    if (nextAt < previousAt) throw new ConvexError({ code: "conflict", reason: "stale_image" });
    if (nextAt === previousAt) throw new ConvexError({ code: "conflict", reason: "image_timestamp_collision" });
  }
  if (stableStringify(prior) === stableStringify(saved) && storedSearchText === searchText) return "unchanged";
  await ctx.db.replace("exhibitions", _id, {
    ...saved,
    searchText,
    ...(imagePending && saved.imageCheckedAt === undefined ? { imagePending } : {}),
  });
  return "updated";
}

export const releaseImageWait = internalMutation({
  args: { exhibitionId: v.id("exhibitions") },
  returns: v.null(),
  handler: async (ctx, { exhibitionId }) => {
    const show = await ctx.db.get("exhibitions", exhibitionId);
    if (show?.imagePending) await ctx.db.patch("exhibitions", exhibitionId, { imagePending: undefined });
    return null;
  },
});

export const publishAfterImageWait = internalAction({
  args: { exhibitionId: v.id("exhibitions") },
  returns: v.null(),
  handler: (ctx, args): Promise<null> =>
    withErrorReporting("exhibitions.publishAfterImageWait", () =>
      ctx.runMutation(internal.exhibitions.releaseImageWait, args),
    ),
});

export const upsertBatch = internalAction({
  args: batchArgs,
  returns: exhibitionBatchResult,
  handler: (ctx, args): Promise<Infer<typeof exhibitionBatchResult>> =>
    withErrorReporting("exhibitions.upsertBatch", () => ctx.runMutation(internal.exhibitions.commitBatch, args)),
});

function currentInRegion(ctx: QueryCtx, region: string, asOf: number) {
  return ctx.db
    .query("exhibitions")
    .withIndex("by_region_finalEndAt", (q) => q.eq("region", region).gte("finalEndAt", asOf));
}

function currentAtMuseum(ctx: QueryCtx, museumId: Id<"museums">, asOf: number) {
  return ctx.db
    .query("exhibitions")
    .withIndex("by_museum_finalEndAt", (q) => q.eq("museumId", museumId).gte("finalEndAt", asOf));
}

const pictureSettled = (row: Doc<"exhibitions">) => row.imageCheckedAt !== undefined || !row.imagePending;

async function visibleMuseum(ctx: QueryCtx, id: Id<"museums">, includeExcluded = false) {
  const museum = await ctx.db.get("museums", id);
  if (!museum || (await isVenueOptedOut(ctx, museum))) return null;
  return includeExcluded || listedInDiscovery(museum) ? museum : null;
}

/** The museums that may be shown, each read once, in the order their IDs first appear. */
async function visibleMuseums(ctx: QueryCtx, ids: Id<"museums">[], includeExcluded = false) {
  const museums = await Promise.all([...new Set(ids)].map((id) => visibleMuseum(ctx, id, includeExcluded)));
  return museums.filter((museum) => museum !== null);
}

async function buildCatalog(
  ctx: QueryCtx,
  rows: Doc<"exhibitions">[],
  {
    museumIds = [],
    includeExcluded = false,
    withDescriptions = false,
  }: { museumIds?: Id<"museums">[]; includeExcluded?: boolean; withDescriptions?: boolean } = {},
): Promise<Infer<typeof exploreRegionCatalog>> {
  const museums = await visibleMuseums(ctx, [...museumIds, ...rows.map((row) => row.museumId)], includeExcluded);
  const visible = new Set(museums.map((museum) => museum._id));
  return {
    museums: museums.map((museum) => ({
      museumId: museum._id,
      name: museum.name,
      city: museum.city ?? null,
      lat: museum.lat,
      lng: museum.lng,
    })),
    exhibitions: rows
      .filter((row) => visible.has(row.museumId))
      .map((row) => ({
        exhibitionId: row._id,
        museumId: row.museumId,
        title: row.title,
        sourceUrl: row.sourceUrl,
        ...(row.imageUrl === undefined ? {} : { imageUrl: row.imageUrl }),
        ...(row.category === undefined ? {} : { category: row.category }),
        ...(withDescriptions && row.description !== undefined ? { description: row.description } : {}),
        viewingPeriods: row.viewingPeriods,
      })),
  };
}

async function placeRegion(ctx: QueryCtx, region: string, asOf: number): Promise<Infer<typeof exploreRegion> | null> {
  const hidden = new Set<Id<"museums">>();
  for await (const row of currentInRegion(ctx, region, asOf)) {
    if (!pictureSettled(row) || hidden.has(row.museumId)) continue;
    const museum = await visibleMuseum(ctx, row.museumId);
    if (museum) return { region, lat: museum.lat, lng: museum.lng };
    hidden.add(row.museumId);
  }
  return null;
}

/** Regions with a show not yet closed, each placed at a visible museum showing one. */
export const regions = query({
  args: { asOf: v.number() },
  returns: v.array(exploreRegion),
  handler: async (ctx, { asOf }) => {
    if (!isTimestamp(asOf)) invalidMetadata();
    const names: string[] = [];
    // Skips from one region to the next along the index instead of reading every show.
    let next = await ctx.db.query("exhibitions").withIndex("by_region_finalEndAt").first();
    while (next) {
      const { region } = next;
      names.push(region);
      next = await ctx.db
        .query("exhibitions")
        .withIndex("by_region_finalEndAt", (q) => q.gt("region", region))
        .first();
    }
    const placed = await Promise.all(names.map((region) => placeRegion(ctx, region, asOf)));
    return placed.filter((region) => region !== null);
  },
});

/** A region's shows that have not closed, with their museums. */
export const inRegion = query({
  args: { region: v.string(), asOf: v.number() },
  returns: exploreRegionCatalog,
  handler: async (ctx, { region, asOf }) => {
    if (!isTimestamp(asOf) || !region || region.length > 100) invalidMetadata();
    const rows = await currentInRegion(ctx, region, asOf).take(MAX_REGION_EXHIBITIONS);
    return buildCatalog(ctx, rows.filter(pictureSettled));
  },
});

/** Local venue tables are candidate lists; discovery still follows the live visibility rules. */
export const discoverableMuseumIds = query({
  args: { region: v.optional(v.string()), museumIds: v.array(v.id("museums")) },
  returns: v.array(v.id("museums")),
  handler: async (ctx, { region, museumIds }) => {
    if (region !== undefined && (!region || region.length > 100)) invalidMetadata();
    if (museumIds.length > MAX_BATCH_SIZE) throw new ConvexError({ code: "batch_too_large" });
    const visible = await visibleMuseums(ctx, museumIds);
    return visible.filter((museum) => region === undefined || museum.region === region).map((museum) => museum._id);
  },
});

/**
 * The museums a phone must leave out of `region` although its table, current to change `since`, lists them: any hidden,
 * moved or removed since, and any opted out there, which the table never learns. Null for a table too far behind to
 * tell in one read, or ahead of this log; the phone then asks about each museum with `discoverableMuseumIds`.
 */
export const unlistedMuseumIds = query({
  args: { region: v.string(), since: v.number() },
  returns: v.union(v.array(v.id("museums")), v.null()),
  handler: async (ctx, { region, since }) => {
    if (!region || region.length > 100 || !Number.isSafeInteger(since)) invalidMetadata();
    const changes = await ctx.db
      .query("venueChanges")
      .withIndex("by_changeVersion", (q) => q.gt("changeVersion", since))
      .take(MAX_LISTING_CHANGES + 1);
    const optOuts = await ctx.db.query("optOuts").take(MAX_LISTING_CHANGES + 1);
    if (changes.length > MAX_LISTING_CHANGES || optOuts.length > MAX_LISTING_CHANGES) return null;
    // Reading the log's end depends on every later change, so a table that is behind, and may stay so, never does.
    if (changes.length === 0 && since > (await latestChangeVersion(ctx))) return null;
    const changed = await Promise.all(
      changes.map(async ({ venueId }) => {
        const museum = await ctx.db.get("museums", venueId);
        const listed = museum?.region === region && listedInDiscovery(museum) && !museum.optOut;
        return listed ? [] : [venueId];
      }),
    );
    const optedOut = await Promise.all(
      optOuts.map(async ({ target: { venueId } }) => {
        const museum = await ctx.db.get("museums", venueId);
        return museum?.region === region ? [venueId] : [];
      }),
    );
    return [...new Set([...changed, ...optedOut].flat())];
  },
});

export const byIds = query({
  args: { exhibitionIds: v.array(v.id("exhibitions")), asOf: v.number() },
  returns: exploreRegionCatalog,
  handler: async (ctx, { exhibitionIds, asOf }) => {
    if (!isTimestamp(asOf)) invalidMetadata();
    if (exhibitionIds.length > MAX_BATCH_SIZE) throw new ConvexError({ code: "batch_too_large" });
    const rows = await Promise.all([...new Set(exhibitionIds)].map((id) => ctx.db.get("exhibitions", id)));
    return buildCatalog(
      ctx,
      rows.filter((row): row is Doc<"exhibitions"> => row !== null && row.finalEndAt >= asOf),
      { includeExcluded: true, withDescriptions: true },
    );
  },
});

export const atMuseum = query({
  args: { museumId: v.id("museums"), asOf: v.number() },
  returns: exploreRegionCatalog,
  handler: async (ctx, { museumId, asOf }) => {
    if (!isTimestamp(asOf)) invalidMetadata();
    const rows = await currentAtMuseum(ctx, museumId, asOf).take(MAX_REGION_EXHIBITIONS);
    return buildCatalog(ctx, rows.filter(pictureSettled), { museumIds: [museumId] });
  },
});

/** Saved museums in the order asked, each with its current shows, independently of a browsing region. */
export const atMuseums = query({
  args: { museumIds: v.array(v.id("museums")), asOf: v.number() },
  returns: exploreRegionCatalog,
  handler: async (ctx, { museumIds, asOf }) => {
    if (!isTimestamp(asOf)) invalidMetadata();
    if (museumIds.length > MAX_MUSEUM_BATCH) throw new ConvexError({ code: "batch_too_large" });
    const ids = [...new Set(museumIds)];
    const rows = [];
    for (const museumId of ids) rows.push(...(await currentAtMuseum(ctx, museumId, asOf).take(MAX_MUSEUM_EXHIBITIONS)));
    return buildCatalog(ctx, rows.filter(pictureSettled), { museumIds: ids });
  },
});

/** Shows not yet closed whose titles match the search, best match first, with their museums. */
export const search = query({
  args: { query: v.string(), today: v.string() },
  returns: exploreRegionCatalog,
  handler: async (ctx, args) => {
    if (!isCalendarDate(args.today)) invalidMetadata();
    const text = catalogSearchText(args.query);
    if (!text) return { museums: [], exhibitions: [] };
    let open: Doc<"exhibitions">[] = [];
    let scanned = 0;
    // Each match is a read of its own, so this stops at the last one shown.
    for await (const row of ctx.db
      .query("exhibitions")
      .withSearchIndex("search_text", (q) => q.search("searchText", text))) {
      if (row.viewingPeriods.some((period) => period.endDate >= args.today) && pictureSettled(row)) open.push(row);
      if (open.length === SEARCH_RESULTS) {
        const found = await buildCatalog(ctx, open);
        if (found.exhibitions.length === SEARCH_RESULTS) return found;
        const visible = new Set(found.museums.map((museum) => museum.museumId));
        open = open.filter((show) => visible.has(show.museumId));
      }
      if (++scanned === SEARCH_SCAN) break;
    }
    return buildCatalog(ctx, open);
  },
});

/** Sets each show's search text from its title, a page at a time; reruns change nothing already set. */
export const backfillSearchText = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  returns: v.null(),
  handler: async (ctx, { cursor = null }) => {
    const page = await ctx.db.query("exhibitions").paginate({ cursor, numItems: BACKFILL_PAGE });
    for (const row of page.page) {
      const searchText = normalizeText(row.title);
      if (row.searchText !== searchText) await ctx.db.patch("exhibitions", row._id, { searchText });
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.exhibitions.backfillSearchText, { cursor: page.continueCursor });
    }
    return null;
  },
});

const MAX_CATEGORIES = 500;

/**
 * Gives shows read before the listing model named categories the ones judged for them by hand. A show that has a
 * category already, from a later read, keeps it.
 */
export const fillCategories = internalMutation({
  args: { categories: v.array(v.object({ exhibitionId: v.id("exhibitions"), category: exhibitionCategory })) },
  returns: v.object({ filled: v.number() }),
  handler: async (ctx, { categories }) => {
    if (categories.length > MAX_CATEGORIES) throw new ConvexError({ code: "batch_too_large" });
    let filled = 0;
    for (const { exhibitionId, category } of categories) {
      const show = await ctx.db.get("exhibitions", exhibitionId);
      if (!show || show.category !== undefined) continue;
      await ctx.db.patch("exhibitions", exhibitionId, { category });
      filled++;
    }
    return { filled };
  },
});

const MAX_DESCRIPTIONS = 500;

// A later edition can reuse an exported exhibition ID, so match the evidence timestamp too.
export const fillDescriptions = internalMutation({
  args: {
    descriptions: v.array(
      v.object({ exhibitionId: v.id("exhibitions"), checkedAt: v.number(), description: v.string() }),
    ),
  },
  returns: v.object({ filled: v.number() }),
  handler: async (ctx, { descriptions }) => {
    if (descriptions.length > MAX_DESCRIPTIONS) throw new ConvexError({ code: "batch_too_large" });
    if (descriptions.some(({ description }) => exhibitionDescription(description) !== description)) invalidMetadata();
    let filled = 0;
    for (const { exhibitionId, checkedAt, description } of descriptions) {
      const show = await ctx.db.get("exhibitions", exhibitionId);
      if (!show || show.checkedAt !== checkedAt || show.description !== undefined) continue;
      await ctx.db.patch("exhibitions", exhibitionId, { description });
      filled++;
    }
    return { filled };
  },
});

/** Leaves out keys with no museum here, so the importer can name them. */
export const venuesForImport = internalQuery({
  args: { venueKeys: v.array(v.string()) },
  returns: v.array(
    v.object({
      venueKey: v.string(),
      museumId: v.id("museums"),
      name: v.string(),
      timeZone: v.string(),
      optOut: v.boolean(),
    }),
  ),
  handler: async (ctx, { venueKeys }) => {
    checkVenueKeys(venueKeys);
    const venues = [];
    for (const venueKey of venueKeys) {
      const venue = await venueByKey(ctx, venueKey);
      if (!venue) continue;
      venues.push({
        venueKey,
        museumId: venue._id,
        name: venue.name,
        timeZone: tzLookup(venue.lat, venue.lng),
        optOut: await isVenueOptedOut(ctx, venue),
      });
    }
    return venues;
  },
});

// A museum's closed shows stay stored, so an import reads back only the shows it wrote.
export const exportByTitles = internalQuery({
  args: { shows: v.array(v.object({ venueKey: v.string(), title: v.string() })) },
  returns: v.array(exhibitionExport),
  handler: async (ctx, { shows }) => {
    if (shows.length > MAX_BATCH_SIZE) throw new ConvexError({ code: "batch_too_large" });
    const result = [];
    for (const { venueKey, title } of shows) {
      const venue = await requireVenue(ctx, venueKey);
      const row = await byMuseumTitle(ctx, venue._id, titleKey(title));
      if (row) result.push(exportRow(row, venueKey));
    }
    return result;
  },
});

export const exportPage = internalQuery({
  args: { paginationOpts: paginationOptsValidator },
  returns: v.object({ page: v.array(exhibitionExport), isDone: v.boolean(), continueCursor: v.string() }),
  handler: async (ctx, { paginationOpts }) => {
    const {
      page: rows,
      isDone,
      continueCursor,
    } = await ctx.db.query("exhibitions").withIndex("by_museum_title").paginate(pagination(paginationOpts));
    const page = [];
    for (const row of rows) {
      const museum = await ctx.db.get("museums", row.museumId);
      if (!museum) throw new ConvexError({ code: "not_found" });
      page.push(exportRow(row, museum.key));
    }
    return { page, isDone, continueCursor };
  },
});
