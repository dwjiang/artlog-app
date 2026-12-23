import { ConvexError, v, type Infer } from "convex/values";

import { guideResearch, narratable, THIN_RESEARCH_FACTS } from "../shared/audio/guide";
import { matchingWebUrl } from "../shared/label/web-page";
import referenceReview from "../shared/sources/reference-review.json";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalQuery, type ActionCtx, type MutationCtx, env } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import { patchArtworkContent, readArtworkContent, type ArtworkContentFields } from "./lib/artworkContent";
import { requireDevice } from "./lib/auth";
import {
  BACKGROUND_PROMPT,
  BACKGROUND_SCHEMA,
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
  parseBackground,
  parseDocent,
  parseFactSheet,
  parseSubjects,
  SUBJECT_PROMPT,
  SUBJECT_SCHEMA,
  withBackground,
  writtenInEnglish,
  type SourceDoc,
} from "./lib/docentPrompts";
import { gatherSources, subjectArticle, trimSources } from "./lib/docentSources";
import { validateDocent } from "./lib/docentValidator";
import { clearNarration } from "./lib/narrationEvidence";
import { readObjectDetails } from "./lib/objectDetails";
import { reportBackendError } from "./lib/observability";
import { limitDevice } from "./lib/rateLimits";
import { isLiveObject } from "./lib/recognitionEligibility";
import { applyReferenceReview, referenceReviewInput, referenceReviewSchema } from "./lib/referenceReview";
import { reserveChat } from "./lib/tokenFactory";
import {
  docentSentence,
  factSheetEntry,
  researchConflict,
  type ConfirmedDetails,
  type FactSheetHoldCause,
  type ResearchConflict,
  type DocentSentence,
  type DocentStatus,
  type FactSheetEntry,
} from "./lib/validators";
import { isVenueOptedOut } from "./lib/venueOptOut";
import schema from "./schema";

// The app's claims block concurrent generation for ten minutes, and every interactive reader treats an older
// claim as stale; the batch job (enrich.claimBatch) reclaims its own after an hour.
export const CLAIM_MS = 10 * 60 * 1000;
// A failed run waits out the docent's hourly limit before an open or a play retries it; "Try again" asks at once.
const FAILED_RESEARCH_RETRY_MS = 60 * 60 * 1000;
// A search that found nothing usable is repeated at most this often, and only when the work is scanned again or
// the enrichment job reaches it; opens and plays never repeat it, and "Try again" asks at once.
const NO_SOURCES_RETRY_MS = 30 * 24 * 60 * 60 * 1000;
// Each chatJson call is retried at most once; linked references add one review call.
// Owner pages add several thousand input tokens, so the timeout allows for longer research inputs.
const MODEL_TIMEOUT_MS = 20_000;
// The scan card waits 60s from identification. Leave one full prose call plus time to save and display it.
const BACKGROUND_CUTOFF_MS = 60_000 - MODEL_TIMEOUT_MS - 5_000;
const BACKGROUND_TIMEOUT_MS = 15_000;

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

type FactSheetHold = Pick<Doc<"artworks">, "factSheetNeedsReview" | "factSheetHoldCauses">;

// Readers check `factSheetNeedsReview`; the causes tell review.listFactSheetHolds why the work is held.
export function holdFactSheet(
  artwork: Pick<Doc<"artworks">, "factSheetHoldCauses">,
  cause: FactSheetHoldCause,
): FactSheetHold {
  const causes = artwork.factSheetHoldCauses ?? [];
  return { factSheetNeedsReview: true, factSheetHoldCauses: causes.includes(cause) ? causes : [...causes, cause] };
}

// A reviewed sheet lifts every cause, takedowns and report removals included, except corrections still open.
export function liftFactSheetHold(correctionOpen: boolean): FactSheetHold {
  return correctionOpen
    ? { factSheetNeedsReview: true, factSheetHoldCauses: ["correction"] }
    : { factSheetNeedsReview: undefined, factSheetHoldCauses: undefined };
}

/** Where an artwork's research stands apart from its written prose; every reader and claimer derives from this. */
export type ResearchRun =
  // Retired, not an established work, or held for review: nothing may research it.
  | { state: "closed" }
  | { state: "claimed" }
  | { state: "noSources"; failedAt?: number }
  | { state: "failed"; failedAt: number }
  | { state: "idle" };

export function researchRun(artwork: Doc<"artworks">, now = Date.now(), claimMs = CLAIM_MS): ResearchRun {
  if (artwork.retiredAt !== undefined || artwork.identityStatus !== "established" || artwork.factSheetNeedsReview) {
    return { state: "closed" };
  }
  // A batch claim keeps the previous outcome so releasing it restores that; while the claim lives, it wins.
  if (artwork.enrichClaimedAt !== undefined && artwork.enrichClaimedAt > now - claimMs) return { state: "claimed" };
  if (artwork.docentNoSources) return { state: "noSources", failedAt: artwork.docentFailedAt };
  if (artwork.docentFailedAt !== undefined) return { state: "failed", failedAt: artwork.docentFailedAt };
  return { state: "idle" };
}

// Opens and plays leave settled research alone and hold off a recent failure; `retry` is the page's Try again.
export function researchWanted(run: ResearchRun, now = Date.now(), { retry = false } = {}): boolean {
  if (run.state === "failed") return retry || run.failedAt <= now - FAILED_RESEARCH_RETRY_MS;
  return run.state === "idle";
}

// The claim gate behind every trigger, the enrichment job's included. A scan card's Try again skips the wait after
// research found nothing.
export function claimable(run: ResearchRun, now: number, { skipNoSourcesWait = false } = {}): boolean {
  if (run.state === "noSources") {
    return skipNoSourcesWait || run.failedAt === undefined || run.failedAt <= now - NO_SOURCES_RETRY_MS;
  }
  return run.state === "idle" || run.state === "failed";
}

/** Starts one research run: a new generation names it, and the expiry marks it failed if it never settles. */
export async function startResearchRun(
  ctx: MutationCtx,
  artwork: Doc<"artworks">,
  { now = Date.now(), expireAfterMs = CLAIM_MS, keepOutcome = false } = {},
): Promise<number> {
  const generation = artwork.enrichGeneration + 1;
  await ctx.db.patch("artworks", artwork._id, {
    enrichClaimedAt: now,
    enrichGeneration: generation,
    ...(keepOutcome ? {} : { docentFailedAt: undefined, docentNoSources: undefined }),
  });
  await ctx.scheduler.runAfter(expireAfterMs, internal.docent.expireClaim, { artworkId: artwork._id, generation });
  return generation;
}

async function claimArtwork(ctx: MutationCtx, artwork: Doc<"artworks">, options: { skipNoSourcesWait?: boolean } = {}) {
  const now = Date.now();
  if (!claimable(researchRun(artwork, now), now, options)) return null;
  if ((await readArtworkContent(ctx, artwork))?.docent?.en?.length) return null;
  return startResearchRun(ctx, artwork, { now });
}

/** Drops research reached under a work's former name so the next open researches it again; prose and holds stay. */
export async function forgetUnwrittenResearch(ctx: MutationCtx, artwork: Doc<"artworks">): Promise<void> {
  const content = await readArtworkContent(ctx, artwork);
  if (!content?.docent?.en?.length && !artwork.factSheetNeedsReview) {
    await clearDocent(ctx, artwork, { includeResearch: true });
  } else {
    await ctx.db.patch("artworks", artwork._id, { docentNoSources: undefined, docentFailedAt: undefined });
  }
}

// An unresearched work reads as writing: a scan's match schedules its run as the card appears.
export function docentStatusOf(artwork: Doc<"artworks">, content: ArtworkContentFields | null): DocentStatus {
  if (content?.docent?.en?.length) return "ready";
  const run = researchRun(artwork);
  if (run.state === "closed" || run.state === "noSources") return "unavailable";
  return run.state === "failed" ? "failed" : "writing";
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
      if (!isLiveObject(object) || !object.ownerId) {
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
    return artwork && claimArtwork(ctx, artwork);
  },
});

// Only a completed search can start a no-sources wait. Expiry supersedes any outcome a batch claim retained.
function failedResearch(noSources: boolean) {
  return { enrichClaimedAt: undefined, docentFailedAt: Date.now(), docentNoSources: noSources || undefined };
}

export const expireClaim = internalMutation({
  args: { artworkId: v.id("artworks"), generation: v.number() },
  returns: v.null(),
  handler: async (ctx, { artworkId, generation }) => {
    const artwork = await ctx.db.get("artworks", artworkId);
    if (artwork?.enrichGeneration === generation && artwork.enrichClaimedAt !== undefined) {
      await ctx.db.patch("artworks", artworkId, failedResearch(false));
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
      ...(needsReview ? holdFactSheet(artwork, "conflicts") : {}),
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
      await ctx.db.patch("artworks", artworkId, failedResearch(noSources));
    }
    return null;
  },
});

// The card's "Try again". It claims the run before scheduling it, so the card never reads as writing without one;
// a live claim means a run is already writing, and the device's hourly limit still gates the work.
export const retry = mutation({
  args: { scanId: v.id("scans") },
  returns: v.null(),
  handler: async (ctx, { scanId }) => {
    const device = await requireDevice(ctx);
    const scan = await ctx.db.get("scans", scanId);
    if (scan?.deviceId === device._id && scan.confirmed && !scan.linked) {
      await startScanDocent(ctx, scan, scan.confirmed);
      return null;
    }
    const named = scan?.linked ?? (scan?.outcome === "confident" ? scan.best : undefined);
    if (!scan || scan.deviceId !== device._id || !named) {
      throw new ConvexError({ code: "invalid_scan" });
    }
    await startResearch(ctx, named.artworkId, device._id, { skipNoSourcesWait: true });
    return null;
  },
});

/** Claims an artwork's research and schedules its run; false when the claim gate refuses. */
export async function startResearch(
  ctx: MutationCtx,
  artworkId: Id<"artworks">,
  deviceId: Id<"devices">,
  options: { skipNoSourcesWait?: boolean } = {},
): Promise<boolean> {
  const artwork = await ctx.db.get("artworks", artworkId);
  const generation = artwork ? await claimArtwork(ctx, artwork, options) : null;
  if (generation === null) return false;
  await ctx.scheduler.runAfter(0, internal.docent.ensure, { artworkId, deviceId, generation });
  return true;
}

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
  webUrl?: string;
  accession?: string;
  owner: Doc<"museums"> | null;
  // Catalogued works get an audio guide; a private scan's details never do.
  backgroundDeadline?: number;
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

const MAX_SUBJECTS = SUBJECT_SCHEMA.maxItems;

// What the work shows, from that subject's own article, for a sheet too thin to tell a story. Extra by nature:
// a failure is reported and leaves the work's own facts as they are.
async function addBackground(
  ctx: ActionCtx,
  model: string,
  artwork: DocentTarget,
  factSheet: FactSheetEntry[],
  deadline: number,
): Promise<FactSheetEntry[]> {
  const remaining = Math.min(BACKGROUND_TIMEOUT_MS, deadline - Date.now());
  if (remaining <= 0) return factSheet;
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(() => controller.abort(), remaining);
  let budget: Awaited<ReturnType<typeof reserveChat>> | undefined;
  try {
    budget = await reserveChat(ctx, 1 + MAX_SUBJECTS);
    const workFacts = guideResearch(factSheet).map(({ text }) => text);
    const subjects = await budget.ask({
      model,
      system: SUBJECT_PROMPT,
      user: JSON.stringify({
        title: artwork.title,
        artist: artwork.artist,
        facts: workFacts,
      }),
      schemaName: "guideSubject",
      schema: SUBJECT_SCHEMA,
      maxTokens: 300,
      parse: parseSubjects,
      timeoutMs: MODEL_TIMEOUT_MS,
      signal,
    });
    for (const subject of subjects.slice(0, MAX_SUBJECTS)) {
      if (signal.aborted) break;
      const article = await subjectArticle(subject, signal);
      if (!article) continue;
      const facts = await budget.ask({
        model,
        system: BACKGROUND_PROMPT,
        user: factSheetUser(article, artwork, workFacts),
        schemaName: "guideBackground",
        schema: BACKGROUND_SCHEMA,
        maxTokens: FACT_SHEET_MAX_TOKENS,
        parse: parseBackground,
        timeoutMs: MODEL_TIMEOUT_MS,
        signal,
      });
      if (signal.aborted) break;
      if (facts.length === 0) continue;
      const extended = withBackground(factSheet, buildFactSheet([facts], [article]));
      if (extended.length > factSheet.length) return extended;
    }
  } catch (error) {
    if (!signal.aborted && !skipped(error)) await reportBackendError(error, "docent.background");
  } finally {
    clearTimeout(timer);
    await budget?.reconcile().catch((error) => reportBackendError(error, "docent.background"));
  }
  return factSheet;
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
      webUrl: context.webUrl,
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
  // Reserve the work's own research and prose first. Optional background has a separate budget.
  const budget = await reserveChat(ctx, cached ? 1 : sources.length + (reviewed.length > 0 ? 2 : 1));
  const maxFacts = factsPerSource(sources);
  const extract = (read: SourceDoc[]) =>
    Promise.allSettled(
      read.map((source) =>
        budget.ask({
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
          const review = await budget.ask({
            model: models.factSheet,
            system: referenceReview.prompt,
            user: JSON.stringify({ input: referenceReviewInput(sources, artwork) }),
            schemaName: "referenceReview",
            schema: referenceReviewSchema(sources),
            maxTokens: 2048,
            parse: (value) => applyReferenceReview(value, sources, artwork),
            timeoutMs: MODEL_TIMEOUT_MS,
          });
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
    const aboutWork = factSheet.filter((fact) => !fact.background);
    const research = guideResearch(aboutWork);
    // Caching only label rows after an outage would prevent the next attempt from reading the missing sources.
    if (research.length === 0 && sourcesUnavailable) {
      return {
        unwritten: "sources_unavailable",
        diagnostics: { stage: "catalogue", sourceCount: sources.length, gatherFailures: gathered?.failures ?? 0 },
      };
    }
    if (
      !cached
      && context.backgroundDeadline !== undefined
      && research.length < THIN_RESEARCH_FACTS
      && narratable(research)
    ) {
      factSheet = await addBackground(ctx, models.factSheet, artwork, factSheet, context.backgroundDeadline);
    }
    // Validated research survives an independent prose failure and can already feed the audio guide.
    if (!cached && !(await saveResearch(factSheet))) return null;
    // Catalogue lines alone make a label, not a story; the work goes without one rather than show filler.
    if (research.length === 0) return { unwritten: "no_prose" };
    const factIds = aboutWork.map((fact) => fact.id);
    const write = async (reservation: typeof budget, previousAttemptProblems?: string) => {
      const prose = await reservation.ask({
        model: models.docent,
        system: DOCENT_PROMPT,
        user: docentUser(aboutWork, previousAttemptProblems),
        schemaName: "docent",
        schema: docentSchema(factIds),
        maxTokens: DOCENT_MAX_TOKENS,
        parse: parseDocent,
        timeoutMs: MODEL_TIMEOUT_MS,
      });
      return validateDocent(
        prose.map(({ sentence, fact_ids }) => ({ sentence, factIds: fact_ids })),
        new Set(factIds),
      );
    };
    let docentEn = await write(budget);
    // Facts copied from another language's page pull a small model into that language.
    if (docentEn.length > 0 && !writtenInEnglish(docentEn.map(({ sentence }) => sentence).join(" "))) {
      const retry = await reserveChat(ctx, 1);
      try {
        docentEn = await write(
          retry,
          "The sentences were not in English. Write them in English, translating the facts.",
        );
      } finally {
        await retry.reconcile();
      }
      if (!writtenInEnglish(docentEn.map(({ sentence }) => sentence).join(" "))) return { unwritten: "prose_rejected" };
    }
    return docentEn.length > 0 ? { docentEn } : { unwritten: "prose_rejected" };
  } finally {
    await budget.reconcile();
  }
}

const skipped = (error: unknown): error is ConvexError<{ code: string }> =>
  error instanceof ConvexError && (error.data.code === "spend_cap" || error.data.code === "rate_limited");

// Reuses a current fact sheet and only rewrites the sentences when they were invalidated. Every claimed run
// that writes nothing marks the artwork failed so the card can offer a retry. Spend and rate limits reach the
// caller, so a listener waiting on the run can be told.
export async function researchArtwork(
  ctx: ActionCtx,
  artworkId: Id<"artworks">,
  deviceId: Id<"devices">,
  claimed?: number,
) {
  const generation = claimed ?? (await ctx.runMutation(internal.docent.claim, { artworkId }));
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
        backgroundDeadline: (context.artwork.enrichClaimedAt ?? Date.now()) + BACKGROUND_CUTOFF_MS,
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

// Scheduled after a confident identification (identify.ts), and with the claim already made by an open or retry;
// the card never waits on it.
export const ensure = internalAction({
  args: { artworkId: v.id("artworks"), deviceId: v.id("devices"), generation: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { artworkId, deviceId, generation }) => {
    try {
      await researchArtwork(ctx, artworkId, deviceId, generation);
    } catch (error) {
      if (!skipped(error)) throw error;
      console.warn("Docent generation skipped", error.data);
    }
    return null;
  },
});

// Confirm and Try again claim as they schedule the run, and every claim ends written, settled or failed, so
// unwritten details without a claim have no run behind them.
export function scanDocentStatus(confirmed: ConfirmedDetails): DocentStatus {
  if (confirmed.docent?.length) return "ready";
  if (confirmed.docentUnavailable) return "unavailable";
  return confirmed.docentClaimedAt === undefined ? "failed" : "writing";
}

async function claimScanDocent(
  ctx: MutationCtx,
  scanId: Id<"scans">,
  confirmed: ConfirmedDetails,
  now = Date.now(),
): Promise<number | null> {
  if (
    !confirmed.fields.artist
    || confirmed.docent?.length
    || confirmed.docentUnavailable
    || (confirmed.docentClaimedAt !== undefined && confirmed.docentClaimedAt > now - CLAIM_MS)
  ) {
    return null;
  }
  const { generation } = confirmed;
  await ctx.db.patch("scans", scanId, {
    confirmed: { ...confirmed, docentClaimedAt: now, docentFailedAt: undefined },
  });
  await ctx.scheduler.runAfter(CLAIM_MS, internal.docent.expireScanClaim, { scanId, generation, claimedAt: now });
  return now;
}

/** Claims a confirmed scan's private docent run and schedules it; a live claim means a run is already writing. */
export async function startScanDocent(
  ctx: MutationCtx,
  scan: Pick<Doc<"scans">, "_id" | "deviceId">,
  confirmed: ConfirmedDetails,
): Promise<void> {
  const claimedAt = await claimScanDocent(ctx, scan._id, confirmed);
  if (claimedAt === null) return;
  await ctx.scheduler.runAfter(0, internal.docent.ensureForScan, {
    scanId: scan._id,
    deviceId: scan.deviceId,
    generation: confirmed.generation,
    claimedAt,
  });
}

const scanTarget = v.object({
  title: v.string(),
  artist: v.string(),
  date: v.optional(v.string()),
  wikidataId: v.optional(v.string()),
});

export const claimScan = internalMutation({
  args: { scanId: v.id("scans"), generation: v.number(), claimedAt: v.optional(v.number()) },
  returns: v.union(
    v.null(),
    v.object({
      claimedAt: v.number(),
      target: scanTarget,
      cachedFactSheet: v.optional(v.array(factSheetEntry)),
      pageUrl: v.optional(v.string()),
      webUrl: v.optional(v.string()),
      accession: v.optional(v.string()),
      owner: v.union(schema.doc("museums"), v.null()),
    }),
  ),
  handler: async (ctx, { scanId, generation, claimedAt }) => {
    const scan = await ctx.db.get("scans", scanId);
    const confirmed = scan?.confirmed;
    const artist = confirmed?.fields.artist;
    if (!scan || !confirmed || !artist || confirmed.generation !== generation) return null;
    // Only a job scheduled without a claim can acquire one here. An expired job cannot restart itself.
    if (claimedAt !== undefined && confirmed.docentClaimedAt !== claimedAt) return null;
    const held = claimedAt ?? (await claimScanDocent(ctx, scanId, confirmed));
    if (held === null) return null;
    const { fields } = confirmed;
    const flow = scan.labelFlow;
    // The verifier's Wikidata item and pages name the label it read, so edits to the work drop them.
    const verified =
      confirmed.source === "label"
      && flow?.stage === "verified"
      && flow.fields.title?.value === fields.title
      && flow.fields.artist?.value === artist;
    const venue = scan.venueId ? await ctx.db.get("museums", scan.venueId) : null;
    const owner = venue && !(await isVenueOptedOut(ctx, venue)) ? venue : null;
    return {
      claimedAt: held,
      target: {
        title: fields.title,
        artist,
        date: fields.date,
        wikidataId: verified ? flow.wikidataId : undefined,
      },
      cachedFactSheet: confirmed.factSheet,
      pageUrl: verified ? flow.sourceUrl : undefined,
      webUrl: verified ? matchingWebUrl(flow, fields) : undefined,
      accession: fields.accession,
      owner,
    };
  },
});

// Generation identifies the confirmed details. Retries of those details have distinct claim times.
const scanClaim = v.object({ scanId: v.id("scans"), generation: v.number(), claimedAt: v.number() });

async function claimedDetails(ctx: MutationCtx, { scanId, generation, claimedAt }: Infer<typeof scanClaim>) {
  const confirmed = (await ctx.db.get("scans", scanId))?.confirmed;
  return confirmed?.generation === generation && confirmed.docentClaimedAt === claimedAt ? confirmed : undefined;
}

export const expireScanClaim = internalMutation({
  args: scanClaim.fields,
  returns: v.null(),
  handler: async (ctx, claim) => {
    const confirmed = await claimedDetails(ctx, claim);
    if (confirmed) {
      await ctx.db.patch("scans", claim.scanId, {
        confirmed: { ...confirmed, docentClaimedAt: undefined, docentFailedAt: Date.now() },
      });
    }
    return null;
  },
});

export const writeScan = internalMutation({
  args: {
    ...scanClaim.fields,
    factSheet: v.optional(v.array(factSheetEntry)),
    docentEn: v.array(docentSentence),
    researchConflicts: v.optional(v.array(researchConflict)),
  },
  returns: v.boolean(),
  handler: async (ctx, { factSheet, docentEn, researchConflicts, ...claim }) => {
    const confirmed = await claimedDetails(ctx, claim);
    if (!confirmed) return false;
    // Conflicting references go to operators for an artwork; a private scan simply goes without prose.
    const conflicted = !!researchConflicts?.length;
    await ctx.db.patch("scans", claim.scanId, {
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
  args: { ...scanClaim.fields, factSheet: v.array(factSheetEntry) },
  returns: v.boolean(),
  handler: async (ctx, { factSheet, ...claim }) => {
    const confirmed = await claimedDetails(ctx, claim);
    if (!confirmed || factSheet.length === 0) return false;
    await ctx.db.patch("scans", claim.scanId, { confirmed: { ...confirmed, factSheet } });
    return true;
  },
});

export const failScan = internalMutation({
  args: { ...scanClaim.fields, unavailable: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { unavailable, ...claim }) => {
    const confirmed = await claimedDetails(ctx, claim);
    if (confirmed) {
      await ctx.db.patch("scans", claim.scanId, {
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
  args: {
    scanId: v.id("scans"),
    deviceId: v.id("devices"),
    generation: v.number(),
    claimedAt: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { scanId, deviceId, generation, claimedAt }) => {
    const context = await ctx.runMutation(internal.docent.claimScan, { scanId, generation, claimedAt });
    if (!context) return null;
    const claim = { scanId, generation, claimedAt: context.claimedAt };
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
        ctx.runMutation(internal.docent.saveScanResearch, { ...claim, factSheet }),
      );
      if (!result) return null;
      if ("unwritten" in result) {
        unavailable = settled(result.unwritten);
        await reportUnwritten(result, "docent.ensureForScan");
        return null;
      }
      written = await ctx.runMutation(internal.docent.writeScan, { ...claim, ...result });
    } catch (error) {
      if (skipped(error)) {
        console.warn("Docent generation skipped", error.data);
        return null;
      }
      await reportBackendError(error, "docent.ensureForScan");
      throw error;
    } finally {
      if (!written) {
        await ctx.runMutation(internal.docent.failScan, { ...claim, unavailable });
      }
    }
    return null;
  },
});
