import { ConvexError, type Infer, v } from "convex/values";

import { placementProposalPayload } from "../shared/attestation/attested-payloads";
import { MAX_ALTERNATE_CROPS, MAX_CROP_CANDIDATES } from "../shared/capture/crop-limits";
import { sameOwner } from "../shared/journal/contracts";
import model from "../shared/model/model-version.json";
import { decodeOrbFeatures, OrbFormatError, type OrbFeatures } from "../shared/orb/features";
import type { Point } from "../shared/orb/homography";
import type { DescriptorMatcher } from "../shared/orb/match";
import { hasEnoughOrbFeatures, type VerifyResult } from "../shared/orb/verify";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalQuery, type ActionCtx } from "./_generated/server";
import { requireAttestedWrite } from "./devices";
import { mutation } from "./functions";
import { requireDeviceFromAction } from "./lib/auth";
import type { ScoredCandidate } from "./lib/calibrator/calibrate";
import { featureIndex } from "./lib/calibrator/features";
import { DEFAULT_CALIBRATOR } from "./lib/calibrator/weights";
import { bestCropIndex, isNormalizedQuad } from "./lib/cropChoice";
import {
  type AlternateCrop,
  type ContentBounds,
  MAX_CANDIDATES,
  MAX_ORB_VERIFICATIONS,
  mergeCropScores,
  runPipeline,
  selectCropCandidates,
} from "./lib/identifyPipeline";
import { scheduleMatchFollowUps } from "./lib/matchFollowUps";
import { isSupported, validateVector } from "./lib/modelVersion";
import { readObjectOrb } from "./lib/objectDetails";
import { reportBackendError, withErrorReporting } from "./lib/observability";
import { createWasmMatcher } from "./lib/orbMatcher";
import { loadOrb } from "./lib/orbStorage";
import { ownerForDevice } from "./lib/ownership";
import type { SearchMatch } from "./lib/pinecone";
import { loadCurrentPlacement } from "./lib/placements";
import { limitDevice } from "./lib/rateLimits";
import { eligibleObject, eligibleVector, recognitionPartition } from "./lib/recognitionEligibility";
import { embeddingArchive } from "./lib/validators";
import { searchVectorIndex } from "./lib/vectorSearch";
import { readVector } from "./lib/vectorStore";
import { searchRecordId } from "./lib/vectorSyncQueue";
import { proposePlacementFromScan } from "./placements";
import { getEmbedding } from "./scanEmbeddings";
import { createScan, scanDisplay, type ScanDisplay } from "./scans";
import schema from "./schema";

const cropScores = v.array(v.union(v.number(), v.null()));
const loadedCandidate = v.object({
  object: schema.doc("objects"),
  artwork: schema.doc("artworks"),
  similarity: v.number(),
  cropScores: v.optional(cropScores),
  runnerUpSimilarity: v.number(),
  placement: v.union(schema.doc("placements"), v.null()),
  institution: v.optional(v.string()),
  orbStorageId: v.optional(v.id("files")),
  keypointCount: v.union(v.number(), v.null()),
  inputSize: v.optional(v.number()),
});
export type LoadedCandidate = Infer<typeof loadedCandidate> & {
  descriptors?: ArrayBuffer;
  keypoints?: ArrayBuffer;
};

export const loadCandidates = internalQuery({
  args: {
    recordIds: v.array(v.string()),
    scores: v.array(v.union(v.number(), cropScores)),
    venueId: v.optional(v.id("museums")),
    now: v.number(),
  },
  returns: v.array(loadedCandidate),
  handler: async (ctx, { recordIds, scores, now, venueId }): Promise<LoadedCandidate[]> => {
    if (recordIds.length !== scores.length || recordIds.length > 2 * MAX_CANDIDATES) {
      throw new ConvexError({ code: "bad_candidates" });
    }
    // Read concurrently so latency does not grow with each additional match.
    const matched = await Promise.all(
      recordIds.map(async (recordId, i) => {
        const vectorId = ctx.db.normalizeId("vectors", recordId.split(":", 1)[0]);
        const score = scores[i];
        const perCrop = typeof score === "number" ? [score] : score;
        if (
          !vectorId
          || perCrop.length === 0
          || perCrop.length > MAX_ALTERNATE_CROPS + 1
          || !perCrop.every((value) => value === null || Number.isFinite(value))
        ) {
          return null;
        }
        const vector = await ctx.db.get("vectors", vectorId);
        if (!vector || searchRecordId(vector) !== recordId || !(await eligibleVector(ctx, vector))) return null;
        let object = await ctx.db.get("objects", vector.objectId);
        if (!object || object.reverted) return null;
        if (object.mergedInto) object = await ctx.db.get("objects", object.mergedInto);
        if (!object || !(await eligibleObject(ctx, object, venueId))) return null;
        return { object, scores: perCrop };
      }),
    );
    const byObject = new Map<Id<"objects">, Pick<LoadedCandidate, "object" | "similarity" | "cropScores">>();
    for (const match of matched) {
      if (!match) continue;
      const previous = byObject.get(match.object._id);
      byObject.set(match.object._id, {
        object: match.object,
        ...mergeCropScores(match.scores, previous?.cropScores),
      });
    }
    const ranked = selectCropCandidates([...byObject.values()], 20, (candidate) => candidate);
    const loaded = await Promise.all(
      ranked.map(async ({ object, similarity, cropScores }): Promise<LoadedCandidate | null> => {
        const [artwork, descriptors, owner, placement] = await Promise.all([
          ctx.db.get("artworks", object.artworkId),
          readObjectOrb(ctx, object),
          object.ownerId ? ctx.db.get("museums", object.ownerId) : null,
          loadCurrentPlacement(ctx, object._id, now),
        ]);
        if (!artwork) return null;
        return {
          object,
          artwork,
          similarity,
          cropScores,
          runnerUpSimilarity: 0,
          placement,
          institution: owner?.name,
          orbStorageId: descriptors?.storageId,
          keypointCount: descriptors?.keypointCount ?? null,
          inputSize: descriptors?.inputSize,
        };
      }),
    );
    const candidates = loaded.filter((candidate) => candidate !== null);
    for (let i = 0; i < candidates.length; i++) {
      candidates[i].runnerUpSimilarity = candidates[i === 0 ? 1 : 0]?.similarity ?? 0;
    }
    return candidates;
  },
});

export const loadContext = internalQuery({
  args: { scanId: v.id("scans") },
  returns: v.object({ visit: v.union(schema.doc("visits"), v.null()), archive: embeddingArchive }),
  handler: async (ctx, { scanId }) => {
    const scan = await ctx.db.get("scans", scanId);
    if (!scan) throw new ConvexError({ code: "scan_not_found" });
    const [visit, device, archive] = await Promise.all([
      scan.visitId ? ctx.db.get("visits", scan.visitId) : null,
      ctx.db.get("devices", scan.deviceId),
      getEmbedding(ctx, scan.embeddingId),
    ]);
    if (!device || device.banned) {
      throw new ConvexError({ code: "device_banned" });
    }
    if (scan.visitId && (!visit || !sameOwner(visit.owner, await ownerForDevice(ctx, device)))) {
      throw new ConvexError({ code: "not_found" });
    }
    if (!archive) throw new ConvexError({ code: "scan_not_found" });
    return {
      visit: visit?.venueId === scan.venueId ? visit : null,
      archive: { archiveId: archive.archiveId, contentHash: archive.contentHash },
    };
  },
});

export const proposeFromScan = mutation({
  args: {
    scanId: v.id("scans"),
    nonce: v.string(),
    assertionBase64: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const device = await requireAttestedWrite(ctx, {
      ...args,
      payload: placementProposalPayload(args.scanId),
    });
    const scan = await ctx.db.get("scans", args.scanId);
    if (
      !scan
      || scan.deviceId !== device._id
      || !scan.venueId
      || scan.status !== "identified"
      || scan.outcome !== "confident"
      || !scan.best
    ) {
      throw new ConvexError({ code: "invalid_scan" });
    }
    return proposePlacementFromScan(ctx, {
      scan,
      objectId: scan.best.objectId,
      proposedVenueId: scan.venueId,
      deviceId: device._id,
      beforeWrite: () => limitDevice(ctx, "placementProposal", device._id),
    });
  },
});

function candidateSignals(scored: ScoredCandidate<LoadedCandidate>[], verifications: Map<Id<"objects">, VerifyResult>) {
  return scored.map(({ candidate, probability, features }) => {
    const verification = verifications.get(candidate.object._id);
    return {
      identityStatus: candidate.object.identityStatus,
      objectId: candidate.object._id,
      similarity: candidate.similarity,
      margin: features[featureIndex("margin")],
      orbInliers: verification?.inlierCount ?? 0,
      probability,
      homographyValid: verification?.verified ?? false,
    };
  });
}

type MatchInput = {
  vector: number[];
  modelVersion: string;
  venueId?: Id<"museums">;
  query: OrbFeatures;
  contentBounds?: ContentBounds;
  /** Other crops of the photo, searched and verified alongside the scan's own. */
  alternates?: (AlternateCrop & { vector: number[] })[];
  visit?: Pick<Doc<"visits">, "lastConfidentGallery" | "lastConfidentAt">;
  capturedAt?: number;
};

export async function matchArtwork(ctx: ActionCtx, input: MatchInput) {
  const vectors = [input.vector, ...(input.alternates ?? []).map((alternate) => alternate.vector)];
  const search = async (venueId?: Id<"museums">) => {
    const partition = recognitionPartition(input.modelVersion, venueId);
    const matches = await Promise.all(
      vectors.map(async (vector, index) => {
        try {
          return await searchVectorIndex(ctx, vector, partition, MAX_CANDIDATES);
        } catch (error) {
          if (index === 0) throw error;
          await reportBackendError(error, "identify.alternateSearch");
          return [];
        }
      }),
    );
    return bestMatches(matches);
  };
  const [established, tentative] = await Promise.all([search(), input.venueId ? search(input.venueId) : []]);
  return matchArtworkFromSearch(ctx, input, established, tentative);
}

type CropMatch = SearchMatch & { cropScores?: (number | null)[] };

/** Keep the primary search intact until ineligible records and duplicate views have been removed. */
function bestMatches(searches: SearchMatch[][]): CropMatch[] {
  const records = new Map<string, (number | null)[]>();
  for (const [index, matches] of searches.entries()) {
    for (const { id, score } of matches) {
      const scores = records.get(id) ?? Array<number | null>(searches.length).fill(null);
      scores[index] = Math.max(scores[index] ?? -1, score);
      records.set(id, scores);
    }
  }
  return [...records]
    .map(([id, cropScores]) => ({
      id,
      cropScores,
      score: mergeCropScores(cropScores).similarity,
    }))
    .sort((a, b) => b.score - a.score)
    .filter((match, index) => index < MAX_CANDIDATES || match.cropScores[0] !== null);
}

export async function matchArtworkFromSearch(
  ctx: ActionCtx,
  input: MatchInput,
  established: CropMatch[],
  tentative: CropMatch[],
) {
  const now = Date.now();
  const load = (matches: typeof established) =>
    ctx.runQuery(internal.identify.loadCandidates, {
      recordIds: matches.map((match) => match.id),
      scores: matches.map((match) => match.cropScores ?? match.score),
      venueId: input.venueId,
      now,
    });
  const [establishedCandidates, tentativeCandidates] = await Promise.all([load(established), load(tentative)]);
  const candidates = [...establishedCandidates, ...tentativeCandidates];
  const references = [establishedCandidates, tentativeCandidates].flatMap((group) =>
    selectCropCandidates(
      group.filter((candidate) => candidate.orbStorageId !== undefined),
      MAX_ORB_VERIFICATIONS,
      (candidate) => candidate,
    ),
  );
  const missing: { candidate: LoadedCandidate; error: unknown }[] = [];
  await Promise.all(
    references.map(async (candidate) => {
      try {
        Object.assign(candidate, await loadOrb(ctx, candidate.orbStorageId!, candidate.keypointCount!));
      } catch (error) {
        if (error instanceof ConvexError && error.data.code === "orb_file_missing") {
          missing.push({ candidate, error });
        } else {
          await handleOrbFailure(candidate, error);
        }
      }
    }),
  );
  await dropReleasedOrbs(ctx, missing);
  const run = (match?: DescriptorMatcher) =>
    runPipeline({
      query: input.query,
      contentBounds: input.contentBounds,
      alternates: input.alternates,
      candidates,
      venueId: input.venueId,
      visit: input.visit,
      capturedAt: input.capturedAt ?? now,
      inputSize: model.inputSize,
      match,
    });
  let result: ReturnType<typeof run>;
  try {
    result = run(createWasmMatcher());
  } catch (error) {
    await reportBackendError(error, "identify.wasmMatcher");
    result = run();
  }
  const { decision, verifications } = result;
  const top = decision.best;
  const verification = top ? verifications.get(top.candidate.object._id) : undefined;
  const best = top
    ? {
        identityStatus: top.candidate.object.identityStatus,
        objectId: top.candidate.object._id,
        artworkId: top.candidate.artwork._id,
        probability: top.probability,
        gallery: top.candidate.placement?.venueId === input.venueId ? top.candidate.placement?.gallery : undefined,
        corners: verification?.verified ? (verification.corners ?? undefined) : undefined,
      }
    : undefined;
  return { decision, verifications, best };
}

async function handleOrbFailure(candidate: LoadedCandidate, error: unknown) {
  if (candidate.cropScores?.[0] !== null) throw error;
  await reportBackendError(error, "identify.alternateOrb");
}

// Releasing an ORB reference deletes its file at once. Ignore a reference replaced or removed after loadCandidates.
async function dropReleasedOrbs(ctx: ActionCtx, missing: { candidate: LoadedCandidate; error: unknown }[]) {
  if (missing.length === 0) return;
  const current = await ctx.runQuery(internal.identify.loadOrbReferences, {
    objectIds: missing.map(({ candidate }) => candidate.object._id),
  });
  for (const [index, { candidate, error }] of missing.entries()) {
    if (current[index] === candidate.orbStorageId) await handleOrbFailure(candidate, error);
    Object.assign(candidate, { orbStorageId: undefined, keypointCount: null, inputSize: undefined });
  }
}

export const loadOrbReferences = internalQuery({
  args: { objectIds: v.array(v.id("objects")) },
  returns: v.array(v.union(v.id("files"), v.null())),
  handler: (ctx, { objectIds }) =>
    Promise.all(
      objectIds.map(async (id) => {
        const object = await ctx.db.get("objects", id);
        return (object && (await readObjectOrb(ctx, object))?.storageId) ?? null;
      }),
    ),
});

async function matchStoredScan(
  ctx: ActionCtx,
  scan: Doc<"scans">,
  crops: Pick<MatchInput, "query" | "alternates" | "contentBounds">,
) {
  const { visit, archive } = await ctx.runQuery(internal.identify.loadContext, { scanId: scan._id });
  return matchArtwork(ctx, {
    vector: await readVector(ctx, archive),
    modelVersion: scan.modelVersion,
    venueId: scan.venueId,
    ...crops,
    visit: visit ?? undefined,
    capturedAt: scan.capturedAt,
  });
}

async function recordMatch(
  ctx: ActionCtx,
  scan: Doc<"scans">,
  { decision, verifications, best }: Awaited<ReturnType<typeof matchArtwork>>,
): Promise<ScanDisplay> {
  const top = decision.best;
  const matches = [...(top ? [top] : []), ...decision.runnerUps];
  const alternateOnlyObjectIds = matches
    .filter(({ candidate }) => candidate.alternateOnly)
    .map(({ candidate }) => candidate.object._id);
  await ctx.runMutation(internal.scans.setResult, {
    scanId: scan._id,
    generation: scan.generation,
    status: "identified",
    outcome: decision.outcome,
    best,
    runnerUps: decision.runnerUps.map(({ candidate, probability }) => ({
      identityStatus: candidate.object.identityStatus,
      objectId: candidate.object._id,
      artworkId: candidate.artwork._id,
      probability,
    })),
    candidateSignals: candidateSignals(matches, verifications),
    alternateOnlyObjectIds: alternateOnlyObjectIds.length > 0 ? alternateOnlyObjectIds : undefined,
    calibratorVersion: decision.calibratorVersion,
  });
  if (decision.outcome === "confident" && top && best) {
    await scheduleMatchFollowUps(ctx, scan, top.candidate.artwork);
  }
  return ctx.runQuery(internal.scans.getDisplay, {
    scanId: scan._id,
    deviceId: scan.deviceId,
  });
}

export function decodeQuery(descriptors: ArrayBuffer, keypoints: ArrayBuffer): OrbFeatures {
  try {
    return decodeOrbFeatures(descriptors, keypoints);
  } catch (error) {
    if (error instanceof OrbFormatError) {
      throw new ConvexError({ code: "bad_features" });
    }
    throw error;
  }
}

const alternateCrop = v.object({
  vector: v.array(v.number()),
  descriptors: v.bytes(),
  keypoints: v.bytes(),
  // Where this crop's letterboxed square lies in the scan's own crop, in crop pixels.
  square: v.array(v.array(v.number())),
});

function decodeAlternate({ vector, descriptors, keypoints, square }: Infer<typeof alternateCrop>) {
  validateVector(vector);
  const corners = square.map(([x, y]): Point => [x, y]);
  if (corners.length !== 4 || !corners.flat().every(Number.isFinite)) throw new ConvexError({ code: "bad_crop" });
  return { vector, features: decodeQuery(descriptors, keypoints), square: corners };
}

export const rankCrops = action({
  args: {
    vectors: v.array(v.array(v.number())),
    modelVersion: v.string(),
    venueId: v.optional(v.id("museums")),
  },
  returns: v.number(),
  handler: async (ctx, args): Promise<number> =>
    withErrorReporting("identify.rankCrops", async () => {
      const device = await requireDeviceFromAction(ctx);
      await limitDevice(ctx, "rankCrops", device._id);
      if (args.vectors.length < 2 || args.vectors.length > MAX_CROP_CANDIDATES) {
        throw new ConvexError({ code: "bad_candidates" });
      }
      if (!isSupported(args.modelVersion)) return 0;
      for (const vector of args.vectors) validateVector(vector);
      const partitions = [undefined, ...(args.venueId ? [args.venueId] : [])].map((venueId) =>
        recognitionPartition(args.modelVersion, venueId),
      );
      const similarities = await Promise.all(
        args.vectors.map(async (vector) => {
          const candidates = await Promise.all(
            partitions.map(async (partition) => {
              const matches = await searchVectorIndex(ctx, vector, partition, MAX_CANDIDATES);
              return ctx.runQuery(internal.identify.loadCandidates, {
                recordIds: matches.map((match) => match.id),
                scores: matches.map((match) => match.score),
                venueId: args.venueId,
                now: Date.now(),
              });
            }),
          );
          return Math.max(0, ...candidates.flat().map((candidate) => candidate.similarity));
        }),
      );
      return bestCropIndex(similarities);
    }),
});

export const identify = action({
  args: {
    scope: v.string(),
    localId: v.string(),
    vector: v.array(v.number()),
    descriptors: v.bytes(),
    keypoints: v.bytes(),
    modelVersion: v.string(),
    venueId: v.optional(v.id("museums")),
    visitId: v.optional(v.id("visits")),
    capturedAt: v.number(),
    // Optional crop geometry locates the identified region in the source photo.
    cropCorners: v.optional(v.array(v.array(v.number()))),
    contentBounds: v.optional(v.object({ x: v.number(), y: v.number(), width: v.number(), height: v.number() })),
    alternates: v.optional(v.array(alternateCrop)),
  },
  returns: scanDisplay,
  handler: async (ctx, args): Promise<ScanDisplay> =>
    withErrorReporting("identify.identify", async () => {
      const device = await requireDeviceFromAction(ctx);
      await limitDevice(ctx, "identify", device._id);
      if (args.cropCorners && !isNormalizedQuad(args.cropCorners)) throw new ConvexError({ code: "bad_crop" });
      if ((args.alternates?.length ?? 0) > MAX_ALTERNATE_CROPS) throw new ConvexError({ code: "bad_candidates" });
      const supported = isSupported(args.modelVersion);
      let crops: Pick<MatchInput, "query" | "alternates" | "contentBounds"> | undefined;
      if (supported) {
        if (args.contentBounds) {
          const { x, y, width, height } = args.contentBounds;
          if (
            !(
              x >= 0
              && y >= 0
              && width > 0
              && height > 0
              && x + width <= model.inputSize
              && y + height <= model.inputSize
            )
          ) {
            throw new ConvexError({ code: "bad_crop" });
          }
        }
        validateVector(args.vector);
        crops = {
          query: decodeQuery(args.descriptors, args.keypoints),
          contentBounds: args.contentBounds,
          alternates: args.alternates?.map(decodeAlternate).filter(({ features }) => hasEnoughOrbFeatures(features)),
        };
      }
      const {
        scan,
        existing,
        alongside: match,
      } = await createScan(
        ctx,
        {
          scope: args.scope,
          deviceId: device._id,
          localId: args.localId,
          venueId: args.venueId,
          visitId: args.visitId,
          modelVersion: args.modelVersion,
          vector: args.vector,
          capturedAt: args.capturedAt,
          cropCorners: args.cropCorners,
        },
        crops
          && (({ venueId, visit }) =>
            matchArtwork(ctx, {
              vector: args.vector,
              modelVersion: args.modelVersion,
              venueId,
              ...crops,
              visit: visit ?? undefined,
              capturedAt: args.capturedAt,
            })),
      );
      const scanId = scan._id;
      if (
        existing
        && (scan.modelVersion !== args.modelVersion
          || scan.status === "identified"
          || scan.status === "unsupported_version")
      ) {
        return ctx.runQuery(internal.scans.getDisplay, {
          scanId,
          deviceId: device._id,
        });
      }
      if (!supported) {
        await ctx.runMutation(internal.scans.setResult, {
          scanId,
          generation: scan.generation,
          status: "unsupported_version",
          calibratorVersion: DEFAULT_CALIBRATOR.version,
          error: "Update the app to identify.",
        });
        return ctx.runQuery(internal.scans.getDisplay, {
          scanId,
          deviceId: device._id,
        });
      }
      return recordMatch(ctx, scan, match ?? (await matchStoredScan(ctx, scan, crops!)));
    }),
});
