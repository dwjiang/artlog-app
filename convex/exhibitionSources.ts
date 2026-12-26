import { ConvexError, v, type Infer } from "convex/values";

import { stableStringify } from "../shared/attestation/stable-stringify";
import { isTimestamp } from "../shared/journal/limits";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { listingSource, syncRefresh } from "./exhibitionRefresh";
import { internalMutation } from "./functions";
import { exhibitionSource } from "./lib/exhibitionSourceValidators";
import { exhibitionBatchResult } from "./lib/exhibitionValidators";
import { withErrorReporting } from "./lib/observability";
import { isVenueOptedOut } from "./lib/venueOptOut";

const batchArgs = { records: v.array(exhibitionSource) };
const MAX_BATCH_SIZE = 100;

function invalidMetadata(): never {
  throw new ConvexError({ code: "invalid_venue", reason: "exhibition_source_metadata" });
}

function checkRecord(record: Infer<typeof exhibitionSource>) {
  if (
    !isTimestamp(record.checkedAt)
    || record.checkedAt > Date.now() + 60000
    || (record.status === "validated") !== record.urls.length > 0
    || record.urls.length > 8
    || !record.outcomeReason.trim()
    || record.outcomeReason.length > 2000
    || (record.status === "missing_website" && record.websiteSnapshot?.trim())
  ) {
    invalidMetadata();
  }
  const seen = new Set<string>();
  for (const listing of record.urls) {
    if (
      !isTimestamp(listing.validatedAt)
      || listing.validatedAt > record.checkedAt
      || !listing.evidence.trim()
      || listing.evidence.length > 2000
      || listing.url.length > 4096
      || listing.url.trim() !== listing.url
    ) {
      invalidMetadata();
    }
    let url: URL;
    try {
      url = new URL(listing.url);
    } catch {
      invalidMetadata();
    }
    if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password) {
      invalidMetadata();
    }
    const key = `${listing.purpose}:${url.href}`;
    if (seen.has(key)) throw new ConvexError({ code: "duplicate_entry", reason: "exhibition_source_url" });
    seen.add(key);
  }
}

export const commitBatch = internalMutation({
  args: batchArgs,
  returns: exhibitionBatchResult,
  handler: async (ctx, { records }) => {
    if (records.length > MAX_BATCH_SIZE || JSON.stringify(records).length > 250000) {
      throw new ConvexError({ code: "batch_too_large" });
    }
    if (new Set(records.map((record) => record.museumId)).size !== records.length) {
      throw new ConvexError({ code: "duplicate_entry", reason: "exhibition_source_museum" });
    }
    const result = { inserted: 0, updated: 0, unchanged: 0 };
    for (const record of records) {
      checkRecord(record);
      const museum = await ctx.db.get("museums", record.museumId);
      if (!museum) throw new ConvexError({ code: "not_found" });
      if ((museum.website ?? null) !== record.websiteSnapshot) {
        throw new ConvexError({ code: "conflict", reason: "website_changed" });
      }
      if (record.status === "validated" && (await isVenueOptedOut(ctx, museum))) {
        throw new ConvexError({ code: "venue_opted_out" });
      }
      const existing = await listingSource(ctx, record.museumId);
      if (!existing) {
        await ctx.db.insert("exhibitionSources", record);
        await syncRefresh(ctx, museum, record);
        result.inserted += 1;
        continue;
      }
      const { _id, _creationTime, ...saved } = existing;
      if (stableStringify(saved) === stableStringify(record)) {
        result.unchanged += 1;
        continue;
      }
      if (existing.checkedAt > record.checkedAt) {
        throw new ConvexError({ code: "conflict", reason: "stale_discovery" });
      }
      if (existing.checkedAt === record.checkedAt) {
        throw new ConvexError({ code: "conflict", reason: "timestamp_collision" });
      }
      // A transient discovery failure says nothing about the listings, so the validated URLs and their schedule stay.
      if (existing.status === "validated" && record.status === "temporary_failure") {
        result.unchanged += 1;
        continue;
      }
      await ctx.db.replace("exhibitionSources", _id, record);
      await syncRefresh(ctx, museum, record, saved);
      result.updated += 1;
    }
    return result;
  },
});

export const upsertBatch = internalAction({
  args: batchArgs,
  returns: exhibitionBatchResult,
  handler: (ctx, args): Promise<Infer<typeof exhibitionBatchResult>> =>
    withErrorReporting("exhibitionSources.upsertBatch", () =>
      ctx.runMutation(internal.exhibitionSources.commitBatch, args),
    ),
});
