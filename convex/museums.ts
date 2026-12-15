import { ConvexError, v } from "convex/values";

import { stableStringify } from "../shared/attestation/stable-stringify";
import { journalVenue } from "../shared/journal/venue";
import { validateGeography } from "../shared/social/contracts";
import { normalizeVenueName } from "../shared/venue-name";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction, internalQuery, type QueryCtx } from "./_generated/server";
import { requireAttestedWrite } from "./devices";
import { internalMutation, mutation } from "./functions";
import { bumpCounter } from "./ingest";
import { probeCollectionSite as probe, websiteUrl } from "./lib/collectionSiteProbe";
import { projectJournalVenue } from "./lib/journalVenue";
import { listedInDiscovery } from "./lib/museumDiscovery";
import { limitDevice } from "./lib/rateLimits";
import { isVenueOptedOut } from "./lib/venueOptOut";
import schema from "./schema";
import { recordVenueChanges } from "./venueChanges";

const signedPayload = {
  nonce: v.string(),
  assertionBase64: v.string(),
  payloadJson: v.string(),
};
// A website that answers 408, 429 or 5xx, or not at all, is probed again later, a few times at most.
const PROBE_ATTEMPTS = 3;
const PROBE_RETRY_MS = 60 * 60 * 1000;
const collectionSite = v.object({
  collectionSiteUrl: v.string(),
  platform: v.union(v.literal("emuseum"), v.literal("iiif"), v.literal("collectionspace"), v.literal("generic")),
});

function checkPayload(payloadJson: string, expected: object) {
  if (payloadJson !== stableStringify(expected)) {
    throw new ConvexError({ code: "invalid_payload" });
  }
}

function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(Math.min(1, h)));
}

async function nearby(ctx: QueryCtx, lat: number, lng: number, radius: number) {
  const delta = ((radius / 6371000) * 180) / Math.PI;
  const rows = await ctx.db
    .query("museums")
    .withIndex("by_lat", (q) => q.gte("lat", Math.max(-90, lat - delta)).lte("lat", Math.min(90, lat + delta)))
    .take(10000);
  if (rows.length === 10000) {
    throw new ConvexError({ code: "venue_search_too_large" });
  }
  return rows
    .map((venue) => ({ venue, distance: distanceMeters({ lat, lng }, venue) }))
    .filter(({ distance }) => distance <= radius)
    .sort((a, b) => a.distance - b.distance);
}

export const confirmPoiVenue = mutation({
  args: {
    city: v.optional(v.string()),
    country: v.optional(v.string()),
    name: v.string(),
    website: v.optional(v.string()),
    lat: v.number(),
    lng: v.number(),
    ...signedPayload,
  },
  returns: v.object({ venueId: v.id("museums"), venue: journalVenue }),
  handler: async (ctx, args) => {
    const fields = {
      city: args.city,
      country: args.country,
      name: args.name,
      website: args.website,
      lat: args.lat,
      lng: args.lng,
    };
    checkPayload(args.payloadJson, {
      action: "museums.confirmPoiVenue",
      ...fields,
    });
    const device = await requireAttestedWrite(ctx, {
      ...args,
      payload: args.payloadJson,
    });
    await limitDevice(ctx, "venueConfirm", device._id);
    if (
      !Number.isFinite(args.lat)
      || Math.abs(args.lat) > 90
      || !Number.isFinite(args.lng)
      || Math.abs(args.lng) > 180
      || !normalizeVenueName(args.name)
      || args.name.length > 300
      || (args.website !== undefined && !websiteUrl(args.website))
    ) {
      throw new ConvexError({ code: "invalid_venue" });
    }
    validateGeography(args);
    const duplicate = (await nearby(ctx, args.lat, args.lng, 100)).find(
      ({ venue }) => normalizeVenueName(venue.name) === normalizeVenueName(args.name),
    );
    if (duplicate) {
      const venue = duplicate.venue.mergedInto
        ? await ctx.db.get("museums", duplicate.venue.mergedInto)
        : duplicate.venue;
      if (!venue || !listedInDiscovery(venue)) {
        throw new ConvexError({ code: "venue_unavailable" });
      }
      return {
        venueId: venue._id,
        venue: projectJournalVenue(venue),
      };
    }
    const seeded = (await nearby(ctx, args.lat, args.lng, 60000)).find(({ venue }) => venue.seedSource !== "poi");
    const venueId = await ctx.db.insert("museums", {
      ...fields,
      name: args.name.trim().replaceAll(/\s+/g, " "),
      key: `poi:${crypto.randomUUID()}`,
      seedSource: "poi",
      region: seeded?.venue.region ?? "country:unknown",
      optOut: false,
      contributionRevision: 0,
    });
    await recordVenueChanges(ctx, [venueId]);
    await bumpCounter(ctx, "museums", 1);
    await ctx.scheduler.runAfter(0, internal.museums.probeCollectionSite, {
      venueId,
    });
    return {
      venueId,
      venue: projectJournalVenue((await ctx.db.get("museums", venueId))!),
    };
  },
});

export const getForProbe = internalQuery({
  args: { venueId: v.id("museums") },
  returns: v.union(schema.doc("museums"), v.null()),
  handler: async (ctx, { venueId }) => {
    const venue = await ctx.db.get("museums", venueId);
    return venue && !(await isVenueOptedOut(ctx, venue)) ? venue : null;
  },
});

export const probeCollectionSite = internalAction({
  args: { venueId: v.id("museums"), attempt: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { venueId, attempt = 1 }) => {
    const venue: Doc<"museums"> | null = await ctx.runQuery(internal.museums.getForProbe, {
      venueId,
    });
    if (!venue?.website || venue.collectionSiteUrl) return null;
    const result = await probe(venue.website);
    if (result === "retry") {
      if (attempt < PROBE_ATTEMPTS) {
        await ctx.scheduler.runAfter(PROBE_RETRY_MS, internal.museums.probeCollectionSite, {
          venueId,
          attempt: attempt + 1,
        });
      }
      return null;
    }
    await ctx.runMutation(internal.museums.applyProbe, {
      venueId,
      website: venue.website,
      result,
    });
    return null;
  },
});

export const applyProbe = internalMutation({
  args: {
    venueId: v.id("museums"),
    website: v.string(),
    result: v.union(collectionSite, v.null()),
  },
  returns: v.null(),
  handler: async (ctx, { venueId, website, result }) => {
    const venue = await ctx.db.get("museums", venueId);
    if (
      !venue
      || (await isVenueOptedOut(ctx, venue))
      || venue.collectionSiteUrl
      || venue.website !== website
      || !result
    ) {
      return null;
    }
    await ctx.db.patch("museums", venueId, {
      collectionSiteUrl: result.collectionSiteUrl,
      platform: result.platform,
    });
    return null;
  },
});
