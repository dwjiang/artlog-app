import { ConvexError, v } from "convex/values";

import { isCatalogueLine } from "../shared/audio/guide";
import referenceReview from "../shared/sources/reference-review.json";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalQuery, type ActionCtx, type MutationCtx, env } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import { patchArtworkContent, readArtworkContent, type ArtworkContentFields } from "./lib/artworkContent";
import { requireDevice } from "./lib/auth";
import {
  DOCENT_MAX_TOKENS,
  DOCENT_PROMPT,
  docentSchema,
  FACT_SHEET_MAX_TOKENS,
  FACT_SHEET_PROMPT,
  buildFactSheet,
  docentUser,
  factSheetSchema,
  factSheetUser,
  factsPerSource,
  parseDocent,
  parseFactSheet,
  writtenInEnglish,
  type SourceDoc,
} from "./lib/docentPrompts";
import { gatherSources, trimSources } from "./lib/docentSources";
import { validateDocent } from "./lib/docentValidator";
import { clearNarration } from "./lib/narrationEvidence";
import { readObjectDetails } from "./lib/objectDetails";
import { reportBackendError } from "./lib/observability";
import { limitDevice } from "./lib/rateLimits";
import { applyReferenceReview, referenceReviewInput, referenceReviewSchema } from "./lib/referenceReview";
import { reserveSpend } from "./lib/spend";
import { chatJson, type ChatJsonResponse } from "./lib/tokenFactory";
import {
  docentSentence,
  factSheetEntry,
  researchConflict,
  type ConfirmedDetails,
  type ResearchConflict,
  type DocentSentence,
  type DocentStatus,
  type FactSheetEntry,
} from "./lib/validators";
import { isVenueOptedOut } from "./lib/venueOptOut";
import schema from "./schema";

// A scan's claim blocks concurrent generation for ten minutes; the batch job (enrich.claimBatch)
// reclaims after an hour.
export const CLAIM_MS = 10 * 60 * 1000;
// A failed run waits out the docent's hourly limit before an open or a play retries it; "Try again" asks at once.
export const FAILED_RESEARCH_RETRY_MS = 60 * 60 * 1000;
// A search that found nothing usable is repeated at most this often, and only when the work is scanned or
// opened again; "Try again" asks at once.
const NO_SOURCES_RETRY_MS = 30 * 24 * 60 * 60 * 1000;
// Each chatJson call is retried at most once; linked references add one review call.
// Owner pages add several thousand input tokens, so the timeout allows for longer research inputs.
const MODEL_TIMEOUT_MS = 20_000;

export async function clearDocent(
  ctx: MutationCtx,
  artwork: Doc<"artworks">,
  { includeResearch = false } = {},
): Promise<void> {
  await patchArtworkContent(ctx, artwork, { docent: undefined, ...(includeResearch ? { factSheet: undefined } : {}) });
  await ctx.db.patch("artworks", artwork._id, {
    ...(includeResearch ? { factSheetUpdatedAt: undefined } : {}),
    docentUpdatedAt: undefined,
    docentNoSources: undefined,
    docentFailedAt: undefined,
    enrichClaimedAt: undefined,
    enrichGeneration: artwork.enrichGeneration + 1,
  });
}

export function docentStatusOf(artwork: Doc<"artworks">, content: ArtworkContentFields | null): DocentStatus {
  if (content?.docent?.en?.length) return "ready";
  if (artwork.factSheetNeedsReview || artwork.docentNoSources) return "unavailable";
  return artwork.docentFailedAt === undefined ? "writing" : "failed";
}

export const load = internalQuery({
  args: { artworkId: v.id("artworks") },
  returns: v.union(
    v.null(),
    v.object({
      artwork: schema.doc("artworks"),
      content: v.union(schema.doc("artworkContent"), v.null()),
      pageUrl: v.optional(v.string()),
      accession: v.optional(v.string()),
      owner: v.union(schema.doc("museums"), v.null()),
    }),
  ),
  handler: async (ctx, { artworkId }) => {
    const artwork = await ctx.db.get("artworks", artworkId);
    if (!artwork || artwork.identityStatus !== "established") return null;
    let pageUrl: string | undefined;
    let accession: string | undefined;
    let owner: Doc<"museums"> | null = null;
    for await (const object of ctx.db.query("objects").withIndex("by_artworkId", (q) => q.eq("artworkId", artworkId))) {
      if (object.reverted || object.mergedInto || !object.ownerId) {
        continue;
      }
      const details = await readObjectDetails(ctx, object);
      if (!details?.pageUrl) continue;
      const museum = await ctx.db.get("museums", object.ownerId);
      if (!museum || (await isVenueOptedOut(ctx, museum))) continue;
      pageUrl = details.pageUrl;
      accession = object.accession;
      owner = museum;
      break;
    }
    return { artwork, content: await readArtworkContent(ctx, artwork), pageUrl, accession, owner };
  },
});

export const claim = internalMutation({
  args: { artworkId: v.id("artworks") },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, { artworkId }) => {
    const artwork = await ctx.db.get("artworks", artworkId);
    if (!artwork || artwork.identityStatus !== "established" || artwork.factSheetNeedsReview) {
      return null;
    }
    const content = await readArtworkContent(ctx, artwork);
    if (content?.docent?.en?.length) return null;
    const now = Date.now();
    if (artwork.enrichClaimedAt !== undefined && artwork.enrichClaimedAt > now - CLAIM_MS) {
      return null;
    }
    if (
      artwork.docentNoSources
      && artwork.docentFailedAt !== undefined
      && artwork.docentFailedAt > now - NO_SOURCES_RETRY_MS
    ) {
      return null;
    }
    const generation = artwork.enrichGeneration + 1;
    await ctx.db.patch("artworks", artworkId, {
      enrichClaimedAt: now,
      enrichGeneration: generation,
      docentFailedAt: undefined,
      docentNoSources: undefined,
    });
    await ctx.scheduler.runAfter(CLAIM_MS, internal.docent.expireClaim, { artworkId, generation });
    return generation;
  },
});

// A run that crashed or timed out never released its claim; readers would show the work as being written forever.
export const expireClaim = internalMutation({
  args: { artworkId: v.id("artworks"), generation: v.number() },
  returns: v.null(),
  handler: async (ctx, { artworkId, generation }) => {
    const artwork = await ctx.db.get("artworks", artworkId);
    if (artwork?.enrichGeneration === generation && artwork.enrichClaimedAt !== undefined) {
      await ctx.db.patch("artworks", artworkId, { enrichClaimedAt: undefined, docentFailedAt: Date.now() });
    }
    return null;
  },
});

export const saveResearch = internalMutation({
  args: { artworkId: v.id("artworks"), generation: v.number(), factSheet: v.array(factSheetEntry) },
  returns: v.boolean(),
  handler: async (ctx, { artworkId, generation, factSheet }) => {
    const artwork = await ctx.db.get("artworks", artworkId);
    if (
      !artwork
      || artwork.retiredAt
      || artwork.identityStatus !== "established"
      || artwork.factSheetNeedsReview
      || artwork.enrichGeneration !== generation
      || factSheet.length === 0
    ) {
      return false;
    }
    await patchArtworkContent(ctx, artwork, { factSheet });
    await ctx.db.patch("artworks", artworkId, { factSheetUpdatedAt: Date.now() });
    return true;
  },
});

// Shared with the Python enrichment job. Omit `factSheet` to rewrite only the sentences.
export const writeEnrichment = internalMutation({
  args: {
    artworkId: v.id("artworks"),
    generation: v.number(),
    factSheet: v.optional(v.array(factSheetEntry)),
    docentEn: v.array(docentSentence),
    researchConflicts: v.optional(v.array(researchConflict)),
  },
  returns: v.boolean(),
  handler: async (ctx, { artworkId, generation, factSheet, docentEn, researchConflicts }) => {
    const artwork = await ctx.db.get("artworks", artworkId);
    if (!artwork) throw new ConvexError({ code: "artwork_not_found" });
    // The generation names the run: a newer claim or an invalidation advances it, while an expired claim
    // (`expireClaim`) only stops showing the run as writing, so a slow run's research still lands.
    if (
      artwork.identityStatus !== "established"
      || artwork.factSheetNeedsReview
      || artwork.enrichGeneration !== generation
    ) {
      return false;
    }
    const now = Date.now();
    const needsReview = !!researchConflicts?.length;
    if (needsReview) await clearNarration(ctx, artworkId);
    await patchArtworkContent(ctx, artwork, {
      ...(factSheet ? { factSheet } : {}),
      researchConflicts: needsReview ? researchConflicts : undefined,
      docent: needsReview ? undefined : { en: docentEn },
    });
    await ctx.db.patch("artworks", artworkId, {
      ...(factSheet ? { factSheetUpdatedAt: now } : {}),
      docentUpdatedAt: needsReview ? undefined : now,
      factSheetNeedsReview: needsReview || undefined,
      enrichClaimedAt: undefined,
      docentFailedAt: undefined,
      docentNoSources: undefined,
    });
    return true;
  },
});

// Ends a claimed run that wrote nothing. A newer claim or an invalidation keeps its own state.
export const fail = internalMutation({
  args: { artworkId: v.id("artworks"), generation: v.number(), noSources: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { artworkId, generation, noSources }) => {
    const artwork = await ctx.db.get("artworks", artworkId);
    if (artwork?.enrichGeneration === generation) {
      await ctx.db.patch("artworks", artworkId, {
        enrichClaimedAt: undefined,
        docentFailedAt: Date.now(),
        docentNoSources: noSources || undefined,
      });
    }
    return null;
  },
});

// The card's "Try again". The run's own claim and the device's hourly limit still gate the work.
export const retry = mutation({
  args: { scanId: v.id("scans") },
  returns: v.null(),
  handler: async (ctx, { scanId }) => {
    const device = await requireDevice(ctx);
    const scan = await ctx.db.get("scans", scanId);
    if (scan?.deviceId === device._id && scan.confirmed && !scan.linked) {
      const { confirmed } = scan;
      if (confirmed.docent?.length || confirmed.docentUnavailable) return null;
      await ctx.db.patch("scans", scanId, { confirmed: { ...confirmed, docentFailedAt: undefined } });
      await ctx.scheduler.runAfter(0, internal.docent.ensureForScan, {
        scanId,
        deviceId: device._id,
        generation: confirmed.generation,
      });
      return null;
    }
    const named = scan?.linked ?? (scan?.outcome === "confident" ? scan.best : undefined);
    if (!scan || scan.deviceId !== device._id || !named) {
      throw new ConvexError({ code: "invalid_scan" });
    }
    const { artworkId } = named;
    await ctx.db.patch("artworks", artworkId, { docentFailedAt: undefined });
    await ctx.scheduler.runAfter(0, internal.docent.ensure, {
      artworkId,
      deviceId: device._id,
    });
    return null;
  },
});

export const invalidateDocent = internalMutation({
  args: {
    artworkId: v.id("artworks"),
    includeResearch: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, { artworkId, includeResearch }) => {
    const artwork = await ctx.db.get("artworks", artworkId);
    if (artwork) {
      await clearDocent(ctx, artwork, { includeResearch });
    }
    return null;
  },
});

type Models = { factSheet: string; docent: string };

function configuredModels(): Models | null {
  const factSheet = env.FACT_SHEET_MODEL;
  const docent = env.DOCENT_MODEL;
  return factSheet && docent ? { factSheet, docent } : null;
}

type DocentTarget = Pick<Doc<"artworks">, "title" | "artist" | "date" | "wikidataId" | "yearStart" | "yearEnd">;
type DocentContext = {
  cachedFactSheet?: FactSheetEntry[];
  pageUrl?: string;
  accession?: string;
  owner: Doc<"museums"> | null;
};
type Generated = {
  docentEn: DocentSentence[];
  researchConflicts?: ResearchConflict[];
};
// Why a run wrote nothing. Research that found nothing to say ("no_sources", or catalogue lines alone) is settled;
// failures, facts the model failed to copy and rejected prose stay retryable.
type UnwrittenReason = "no_sources" | "sources_unavailable" | "no_facts" | "no_prose" | "prose_rejected";
type Unwritten = {
  unwritten: UnwrittenReason;
  diagnostics?: { stage: "gather" | "selection" | "catalogue"; sourceCount: number; gatherFailures: number };
};
const settled = (reason: UnwrittenReason) => reason === "no_sources" || reason === "no_prose";

// Empty and label-only research are expected; other failures leave the written docent retryable.
async function reportUnwritten(
  { unwritten: reason, diagnostics }: Unwritten,
  operation: string,
  artworkId?: Id<"artworks">,
) {
  if (reason === "no_sources" || reason === "no_prose") return;
  await reportBackendError(new ConvexError({ code: "research_failed", reason }), operation, { artworkId, diagnostics });
}

// Only successful empty research is permanent; source failures and rejected model output stay retryable.
async function generate(
  ctx: ActionCtx,
  models: Models,
  artwork: DocentTarget,
  context: DocentContext,
  saveResearch: (factSheet: FactSheetEntry[]) => Promise<boolean>,
): Promise<Generated | Unwritten | null> {
  const cached = context.cachedFactSheet?.length ? context.cachedFactSheet : undefined;
  let gathered: Awaited<ReturnType<typeof gatherSources>> | undefined;
  if (!cached) {
    // Checked before the search so a blocked model run does not spend a Tavily credit for nothing: the
    // least a run needs is one fact-sheet call and the docent, each possibly sent twice.
    await ctx.runQuery(internal.spend.assertCap, { kind: "tokenFactory", amount: 4 });
    gathered = await gatherSources(ctx, {
      artwork,
      owner: context.owner,
      pageUrl: context.pageUrl,
      accession: context.accession,
    });
    if (gathered.sources.length === 0) {
      return gathered.failures > 0
        ? {
            unwritten: "sources_unavailable",
            diagnostics: { stage: "gather", sourceCount: 0, gatherFailures: gathered.failures },
          }
        : { unwritten: "no_sources" };
    }
  }
  const sources = gathered?.sources ?? [];
  let sourcesUnavailable = (gathered?.failures ?? 0) > 0;
  const reviewed = sources.filter((source) => source.referenceUrl);
  // A fact-sheet call per source, the docent and any reference review; chatJson may send each request twice.
  const reserved = 2 * (cached ? 1 : sources.length + (reviewed.length > 0 ? 2 : 1));
  const day = await reserveSpend(ctx, "tokenFactory", reserved);
  const reservations = [{ day, reserved, actual: 0 }];
  // Counts every request sent, including those of a call that failed.
  const counted = async <T>(request: Promise<ChatJsonResponse<T>>, reservation = reservations[0]): Promise<T> => {
    try {
      const response = await request;
      reservation.actual += response.calls;
      return response.value;
    } catch (error) {
      if (error instanceof ConvexError && typeof error.data.calls === "number") reservation.actual += error.data.calls;
      throw error;
    }
  };
  const maxFacts = factsPerSource(sources);
  const extract = (read: SourceDoc[]) =>
    Promise.allSettled(
      read.map((source) =>
        counted(
          chatJson({
            model: models.factSheet,
            system: FACT_SHEET_PROMPT,
            user: factSheetUser(source, artwork),
            schemaName: "factSheet",
            schema: factSheetSchema(maxFacts),
            maxTokens: FACT_SHEET_MAX_TOKENS,
            parse: parseFactSheet,
            timeoutMs: MODEL_TIMEOUT_MS,
          }),
        ),
      ),
    );
  try {
    let factSheet = cached;
    if (!factSheet) {
      // The museum's own text and uncited sources need no review, so they are read while the review runs.
      const catalogue = trimSources(sources.filter((source) => !source.referenceUrl || source.firstParty));
      const catalogueFacts = extract(catalogue);
      let accepted: SourceDoc[] = [];
      if (reviewed.length > 0) {
        try {
          const review = await counted(
            chatJson({
              model: models.factSheet,
              system: referenceReview.prompt,
              user: JSON.stringify({ input: referenceReviewInput(sources, artwork) }),
              schemaName: "referenceReview",
              schema: referenceReviewSchema(sources),
              maxTokens: 2048,
              parse: (value) => applyReferenceReview(value, sources, artwork),
              timeoutMs: MODEL_TIMEOUT_MS,
            }),
          );
          if (review.incomplete) {
            sourcesUnavailable = true;
            await reportBackendError(
              new ConvexError({ code: "model_error", reason: "schema", schema: "referenceReview" }),
              "docent.referenceReview",
              { diagnostics: review.diagnostics },
            );
          }
          if (review.conflicts.length > 0) {
            await catalogueFacts;
            return { docentEn: [], researchConflicts: review.conflicts };
          }
          accepted = review.sources.filter((source) => source.referenceUrl && !source.firstParty);
        } catch (error) {
          if (skipped(error)) throw error;
          // An unreadable review leaves its references out; the catalogue research stands on its own.
          sourcesUnavailable = true;
          await reportBackendError(error, "docent.referenceReview");
        }
      }
      // Re-trimming the trimmed catalogue changes nothing, so the references follow it in the same budget.
      const references = trimSources([...catalogue, ...accepted]).slice(catalogue.length);
      const read = [...catalogue, ...references];
      if (read.length === 0) {
        return sourcesUnavailable
          ? {
              unwritten: "sources_unavailable",
              diagnostics: { stage: "selection", sourceCount: sources.length, gatherFailures: gathered?.failures ?? 0 },
            }
          : { unwritten: "no_sources" };
      }
      const extracted = [...(await catalogueFacts), ...(await extract(references))];
      // A source that runs out of tokens stalled on its required first fact and has nothing to give. Any other
      // failure of the museum's own text fails the run, since a retry may read it; a lesser source is left out
      // rather than costing the work its story, unless no source gave facts at all.
      const failed = extracted.flatMap((result, index) =>
        result.status === "rejected"
        && !(result.reason instanceof ConvexError && result.reason.data.reason === "truncated")
          ? [{ error: result.reason as unknown, source: read[index] }]
          : [],
      );
      const gaveFacts = extracted.some((result) => result.status === "fulfilled" && result.value.length > 0);
      const essential = failed.find(({ source }) => source.firstParty || !gaveFacts);
      if (essential) throw essential.error;
      sourcesUnavailable ||= failed.length > 0;
      for (const { error } of failed) await reportBackendError(error, "docent.factSheet");
      factSheet = buildFactSheet(
        extracted.map((result) => (result.status === "fulfilled" ? result.value : [])),
        read,
      );
    }
    if (factSheet.length === 0) return { unwritten: "no_facts" };
    const hasProse = factSheet.some((fact) => !isCatalogueLine(fact.text));
    // Caching only label rows after an outage would prevent the next attempt from reading the missing sources.
    if (!hasProse && sourcesUnavailable) {
      return {
        unwritten: "sources_unavailable",
        diagnostics: { stage: "catalogue", sourceCount: sources.length, gatherFailures: gathered?.failures ?? 0 },
      };
    }
    // Validated research survives an independent prose failure and can already feed the audio guide.
    if (!cached && !(await saveResearch(factSheet))) return null;
    // Catalogue lines alone make a label, not a story; the work goes without one rather than show filler.
    if (!hasProse) return { unwritten: "no_prose" };
    const factIds = factSheet.map((fact) => fact.id);
    const write = async (previousAttemptProblems?: string) => {
      let reservation = reservations[0];
      if (previousAttemptProblems) {
        reservation = { day: await reserveSpend(ctx, "tokenFactory", 2), reserved: 2, actual: 0 };
        reservations.push(reservation);
      }
      const prose = await counted(
        chatJson({
          model: models.docent,
          system: DOCENT_PROMPT,
          user: docentUser(factSheet, previousAttemptProblems),
          schemaName: "docent",
          schema: docentSchema(factIds),
          maxTokens: DOCENT_MAX_TOKENS,
          parse: parseDocent,
          timeoutMs: MODEL_TIMEOUT_MS,
        }),
        reservation,
      );
      return validateDocent(
        prose.map(({ sentence, fact_ids }) => ({ sentence, factIds: fact_ids })),
        new Set(factIds),
      );
    };
    let docentEn = await write();
    // Facts copied from another language's page pull a small model into that language.
    if (docentEn.length > 0 && !writtenInEnglish(docentEn.map(({ sentence }) => sentence).join(" "))) {
      docentEn = await write("The sentences were not in English. Write them in English, translating the facts.");
      if (!writtenInEnglish(docentEn.map(({ sentence }) => sentence).join(" "))) return { unwritten: "prose_rejected" };
    }
    return docentEn.length > 0 ? { docentEn } : { unwritten: "prose_rejected" };
  } finally {
    for (const reservation of reservations) {
      await ctx.runMutation(internal.spend.reconcile, { kind: "tokenFactory", ...reservation });
    }
  }
}

const skipped = (error: unknown): error is ConvexError<{ code: string }> =>
  error instanceof ConvexError && (error.data.code === "spend_cap" || error.data.code === "rate_limited");

// Reuses a current fact sheet and only rewrites the sentences when they were invalidated. Every claimed run
// that writes nothing marks the artwork failed so the card can offer a retry. Spend and rate limits reach the
// caller, so a listener waiting on the run can be told.
export async function researchArtwork(ctx: ActionCtx, artworkId: Id<"artworks">, deviceId: Id<"devices">) {
  const generation = await ctx.runMutation(internal.docent.claim, {
    artworkId,
  });
  if (generation === null) return;
  let written = false;
  let noSources = false;
  try {
    const models = configuredModels();
    if (!models) {
      console.warn("FACT_SHEET_MODEL or DOCENT_MODEL is not configured; skipping docent generation");
      await reportBackendError(new ConvexError({ code: "model_unconfigured" }), "docent.ensure");
      return;
    }
    const context = await ctx.runQuery(internal.docent.load, { artworkId });
    if (!context || context.artwork.enrichGeneration !== generation || context.artwork.factSheetNeedsReview) {
      return;
    }
    await limitDevice(ctx, "docent", deviceId);
    const result = await generate(
      ctx,
      models,
      context.artwork,
      {
        cachedFactSheet: context.content?.factSheet,
        pageUrl: context.pageUrl,
        accession: context.accession,
        owner: context.owner,
      },
      (factSheet) => ctx.runMutation(internal.docent.saveResearch, { artworkId, generation, factSheet }),
    );
    if (!result) return;
    if ("unwritten" in result) {
      noSources = settled(result.unwritten);
      await reportUnwritten(result, "docent.ensure", artworkId);
      return;
    }
    written = await ctx.runMutation(internal.docent.writeEnrichment, {
      artworkId,
      generation,
      ...result,
    });
  } catch (error) {
    if (!skipped(error)) await reportBackendError(error, "docent.ensure", { artworkId });
    throw error;
  } finally {
    if (!written) {
      await ctx.runMutation(internal.docent.fail, { artworkId, generation, noSources });
    }
  }
}

// Scheduled after a confident identification (identify.ts) and by retry; the card never waits on it.
export const ensure = internalAction({
  args: { artworkId: v.id("artworks"), deviceId: v.id("devices") },
  returns: v.null(),
  handler: async (ctx, { artworkId, deviceId }) => {
    try {
      await researchArtwork(ctx, artworkId, deviceId);
    } catch (error) {
      if (!skipped(error)) throw error;
      console.warn("Docent generation skipped", error.data);
    }
    return null;
  },
});

export function scanDocentStatus(confirmed: ConfirmedDetails): DocentStatus {
  if (confirmed.docent?.length) return "ready";
  if (confirmed.docentUnavailable) return "unavailable";
  return confirmed.docentFailedAt === undefined ? "writing" : "failed";
}

const scanTarget = v.object({
  title: v.string(),
  artist: v.string(),
  date: v.optional(v.string()),
  wikidataId: v.optional(v.string()),
});

export const claimScan = internalMutation({
  args: { scanId: v.id("scans"), generation: v.number() },
  returns: v.union(
    v.null(),
    v.object({
      target: scanTarget,
      cachedFactSheet: v.optional(v.array(factSheetEntry)),
      pageUrl: v.optional(v.string()),
      accession: v.optional(v.string()),
      owner: v.union(schema.doc("museums"), v.null()),
    }),
  ),
  handler: async (ctx, { scanId, generation }) => {
    const scan = await ctx.db.get("scans", scanId);
    const confirmed = scan?.confirmed;
    const artist = confirmed?.fields.artist;
    const now = Date.now();
    if (
      !scan
      || !confirmed
      || !artist
      || confirmed.generation !== generation
      || scanDocentStatus(confirmed) === "ready"
      || confirmed.docentUnavailable
      || (confirmed.docentClaimedAt !== undefined && confirmed.docentClaimedAt > now - CLAIM_MS)
    ) {
      return null;
    }
    await ctx.db.patch("scans", scanId, {
      confirmed: { ...confirmed, docentClaimedAt: now, docentFailedAt: undefined },
    });
    await ctx.scheduler.runAfter(CLAIM_MS, internal.docent.expireScanClaim, { scanId, generation, claimedAt: now });
    const { fields } = confirmed;
    const flow = scan.labelFlow;
    // The verifier's Wikidata item and museum page name the label it read, so edits to the work drop them.
    const verified =
      confirmed.source === "label"
      && flow?.stage === "verified"
      && flow.fields.title?.value === fields.title
      && flow.fields.artist?.value === artist;
    const venue = scan.venueId ? await ctx.db.get("museums", scan.venueId) : null;
    const owner = venue && !(await isVenueOptedOut(ctx, venue)) ? venue : null;
    return {
      target: {
        title: fields.title,
        artist,
        date: fields.date,
        wikidataId: verified ? flow.wikidataId : undefined,
      },
      cachedFactSheet: confirmed.factSheet,
      pageUrl: verified ? flow.sourceUrl : undefined,
      accession: fields.accession,
      owner,
    };
  },
});

export const expireScanClaim = internalMutation({
  args: { scanId: v.id("scans"), generation: v.number(), claimedAt: v.number() },
  returns: v.null(),
  handler: async (ctx, { scanId, generation, claimedAt }) => {
    const confirmed = (await ctx.db.get("scans", scanId))?.confirmed;
    if (confirmed?.generation === generation && confirmed.docentClaimedAt === claimedAt) {
      await ctx.db.patch("scans", scanId, {
        confirmed: { ...confirmed, docentClaimedAt: undefined, docentFailedAt: Date.now() },
      });
    }
    return null;
  },
});

export const writeScan = internalMutation({
  args: {
    scanId: v.id("scans"),
    generation: v.number(),
    factSheet: v.optional(v.array(factSheetEntry)),
    docentEn: v.array(docentSentence),
    researchConflicts: v.optional(v.array(researchConflict)),
  },
  returns: v.boolean(),
  handler: async (ctx, { scanId, generation, factSheet, docentEn, researchConflicts }) => {
    const scan = await ctx.db.get("scans", scanId);
    const confirmed = scan?.confirmed;
    if (!confirmed || confirmed.generation !== generation || confirmed.docentClaimedAt === undefined) return false;
    // Conflicting references go to operators for an artwork; a private scan simply goes without prose.
    const conflicted = !!researchConflicts?.length;
    await ctx.db.patch("scans", scanId, {
      confirmed: {
        ...confirmed,
        ...(factSheet ? { factSheet } : {}),
        docent: conflicted ? undefined : docentEn,
        docentUnavailable: conflicted || undefined,
        docentClaimedAt: undefined,
        docentFailedAt: undefined,
      },
    });
    return true;
  },
});

export const saveScanResearch = internalMutation({
  args: { scanId: v.id("scans"), generation: v.number(), factSheet: v.array(factSheetEntry) },
  returns: v.boolean(),
  handler: async (ctx, { scanId, generation, factSheet }) => {
    const scan = await ctx.db.get("scans", scanId);
    const confirmed = scan?.confirmed;
    if (
      !confirmed
      || confirmed.generation !== generation
      || confirmed.docentClaimedAt === undefined
      || factSheet.length === 0
    ) {
      return false;
    }
    await ctx.db.patch("scans", scanId, { confirmed: { ...confirmed, factSheet } });
    return true;
  },
});

export const failScan = internalMutation({
  args: { scanId: v.id("scans"), generation: v.number(), unavailable: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { scanId, generation, unavailable }) => {
    const scan = await ctx.db.get("scans", scanId);
    const confirmed = scan?.confirmed;
    if (confirmed?.generation === generation) {
      await ctx.db.patch("scans", scanId, {
        confirmed: {
          ...confirmed,
          docentClaimedAt: undefined,
          ...(unavailable ? { docentUnavailable: true } : { docentFailedAt: Date.now() }),
        },
      });
    }
    return null;
  },
});

// Scheduled when the owner confirms a scan's details and by retry. Research that finds nothing to
// cite settles as unavailable; any other run that writes nothing stays retryable.
export const ensureForScan = internalAction({
  args: { scanId: v.id("scans"), deviceId: v.id("devices"), generation: v.number() },
  returns: v.null(),
  handler: async (ctx, { scanId, deviceId, generation }) => {
    const context = await ctx.runMutation(internal.docent.claimScan, { scanId, generation });
    if (!context) return null;
    let written = false;
    let unavailable = false;
    try {
      const models = configuredModels();
      if (!models) {
        console.warn("FACT_SHEET_MODEL or DOCENT_MODEL is not configured; skipping docent generation");
        await reportBackendError(new ConvexError({ code: "model_unconfigured" }), "docent.ensureForScan");
        return null;
      }
      await limitDevice(ctx, "docent", deviceId);
      const result = await generate(ctx, models, context.target, context, (factSheet) =>
        ctx.runMutation(internal.docent.saveScanResearch, { scanId, generation, factSheet }),
      );
      if (!result) return null;
      if ("unwritten" in result) {
        unavailable = settled(result.unwritten);
        await reportUnwritten(result, "docent.ensureForScan");
        return null;
      }
      written = await ctx.runMutation(internal.docent.writeScan, { scanId, generation, ...result });
    } catch (error) {
      if (skipped(error)) {
        console.warn("Docent generation skipped", error.data);
        return null;
      }
      await reportBackendError(error, "docent.ensureForScan");
      throw error;
    } finally {
      if (!written) {
        await ctx.runMutation(internal.docent.failScan, { scanId, generation, unavailable });
      }
    }
    return null;
  },
});
