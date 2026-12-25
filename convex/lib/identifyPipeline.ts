import { decodeOrbFeatures, type OrbFeatures } from "../../shared/orb/features";
import { applyHomography, solveHomography, type Point } from "../../shared/orb/homography";
import type { DescriptorMatcher } from "../../shared/orb/match";
import { verifyOrb, type VerifyResult } from "../../shared/orb/verify";
import type { Doc, Id } from "../_generated/dataModel";
import { decide, scoreCandidates, type Decision } from "./calibrator/calibrate";
import type { GalleryRelation } from "./calibrator/features";
import { DEFAULT_CALIBRATOR, type CalibratorConfig } from "./calibrator/weights";
import { effectiveObjectPenalty } from "./rejectionPenalty";

const GALLERY_TTL_MS = 15 * 60_000;
export const MAX_ORB_VERIFICATIONS = 10;
/** Candidates scoring sees: the pool calibrator training retrieves, so margins and inlier leads mean the same here. */
export const MAX_CANDIDATES = 32;

/** Everything scoring reads, so an offline package can ship these fields instead of whole documents. */
export type PipelineCandidate = {
  object: Pick<Doc<"objects">, "_id" | "identityStatus" | "ownerId" | "calibratorPenalty" | "rejectionPenalty">;
  artwork: Pick<Doc<"artworks">, "_id">;
  placement: Pick<Doc<"placements">, "venueId" | "gallery" | "onView"> | null;
  similarity: number;
  /** Retrieval scores in capture order, primary first. Null means the search did not return this object. */
  cropScores?: (number | null)[];
  keypointCount: number | null;
  inputSize?: number;
  descriptors?: ArrayBuffer;
  keypoints?: ArrayBuffer;
};

/** Another crop of the scanned photo, which may show the artwork better than the scan's own crop. */
export type AlternateCrop = {
  features: OrbFeatures;
  /** Where this crop's letterboxed square lies in the scan's own crop, in crop pixels. */
  square: Point[];
};

export type ContentBounds = { x: number; y: number; width: number; height: number };

type PipelineInput<T extends PipelineCandidate> = {
  contentBounds?: ContentBounds;
  query: OrbFeatures;
  alternates?: AlternateCrop[];
  candidates: T[];
  venueId?: string;
  visit?: { lastConfidentGallery?: string; lastConfidentAt?: number };
  // When the query photo was taken. The visit's lastConfidentAt is an earlier scan's capture time on the phone's
  // clock, so gallery recency compares the two captures rather than either with server time.
  capturedAt: number;
  inputSize: number;
  config?: CalibratorConfig;
  match?: DescriptorMatcher;
};
/** Only the primary embedding survives the search, so record where it cannot support a match. */
type MatchedCandidate<T> = T & { alternateOnly: boolean };

type PipelineResult<T> = {
  decision: Decision<MatchedCandidate<T>>;
  verifications: Map<Id<"objects">, VerifyResult>;
};
type PipelineSteps<T> = Generator<void, PipelineResult<T>, void>;

/** Multiple reference views can return the same object. Keep each crop's best score until its geometry is checked. */
export function mergeCropScores(scores: (number | null)[], previous?: (number | null)[]) {
  const cropScores = previous
    ? scores.map((score, i) => {
        const prior = previous[i];
        return prior != null && (score === null || prior > score) ? prior : score;
      })
    : scores;
  return { cropScores, similarity: Math.max(...cropScores.map((score) => score ?? -1)) };
}

/** Keep the primary shortlist intact if alternate hits fail verification. Allow at most half a pool of extra hits. */
export function selectCropCandidates<T>(
  items: T[],
  limit: number,
  scores: (item: T) => Pick<PipelineCandidate, "similarity" | "cropScores">,
): T[] {
  const ranked = [...items].sort((a, b) => scores(b).similarity - scores(a).similarity);
  if (ranked.length <= limit || !ranked.some((item) => (scores(item).cropScores?.length ?? 0) > 1)) {
    return ranked.slice(0, limit);
  }
  const primary = (item: T) => {
    const { cropScores, similarity } = scores(item);
    return cropScores ? cropScores[0] : similarity;
  };
  const selected = new Set(
    ranked
      .filter((item) => primary(item) != null)
      .sort((a, b) => primary(b)! - primary(a)!)
      .slice(0, limit),
  );
  const capacity = Math.max(limit, selected.size + Math.floor(limit / 2));
  for (const item of ranked.slice(0, limit)) {
    if (selected.size === capacity) break;
    selected.add(item);
  }
  return ranked.filter((item) => selected.has(item));
}

function projectAlternates({ alternates = [], inputSize, contentBounds }: PipelineInput<PipelineCandidate>) {
  // Without letterbox metadata, use the central quarter along each axis to avoid padding on narrow portraits.
  const bounds = contentBounds ?? {
    x: (inputSize * 3) / 8,
    y: (inputSize * 3) / 8,
    width: inputSize / 4,
    height: inputSize / 4,
  };
  return alternates.flatMap(({ features, square }, index) => {
    const transform = solveHomography(
      [
        [0, 0],
        [inputSize, 0],
        [inputSize, inputSize],
        [0, inputSize],
      ],
      square,
    );
    if (!transform) return [];
    const project = (x: number, y: number) => applyHomography(transform, x, y);
    // The reference square can cover a neighboring painting with its padding alone.
    const inlierInRegion = (x: number, y: number) => {
      const [u, v] = project(x, y);
      return u >= bounds.x && u <= bounds.x + bounds.width && v >= bounds.y && v <= bounds.y + bounds.height;
    };
    return [{ features, project, inlierInRegion, scoreIndex: index + 1 }];
  });
}

/** The work spans the crop's center, or sits near it when the crop kept more, such as a phone showing the painting. */
function sharesCenter(corners: Point[], inputSize: number): boolean {
  const center = inputSize / 2;
  const turns = corners.map(([ax, ay], i) => {
    const [bx, by] = corners[(i + 1) % corners.length];
    return Math.sign((bx - ax) * (center - ay) - (by - ay) * (center - ax));
  });
  if (turns.every((turn) => turn === turns[0])) return true;
  return [0, 1].every((axis) => {
    const middle = corners.reduce((sum, corner) => sum + corner[axis], 0) / corners.length;
    return Math.abs(middle - center) <= inputSize / 4;
  });
}

function* verifyCandidates<T extends PipelineCandidate>(input: PipelineInput<T>) {
  const alternates = projectAlternates(input);
  const verifications = new Map<Id<"objects">, VerifyResult>();
  const references = new Set(
    selectCropCandidates(
      input.candidates.filter((candidate) => candidate.descriptors && candidate.keypoints),
      MAX_ORB_VERIFICATIONS,
      (candidate) => candidate,
    ),
  );
  // Retrieval uses every crop. Only scores from the selected crop or a verified overlapping alternate may compete.
  const candidates: MatchedCandidate<T>[] = [];
  for (const candidate of input.candidates) {
    const { cropScores } = candidate;
    let similarity = cropScores ? cropScores[0] : candidate.similarity;
    let alternateOnly = similarity === null;
    if (references.has(candidate) && candidate.descriptors && candidate.keypoints) {
      const reference = decodeOrbFeatures(candidate.descriptors, candidate.keypoints);
      const inputSize = candidate.inputSize ?? input.inputSize;
      const own = verifyOrb(input.query, reference, { inputSize, match: input.match });
      yield;
      let best = own;
      for (const { features, project, inlierInRegion, scoreIndex } of alternates) {
        const result = verifyOrb(features, reference, { inputSize, inlierInRegion, match: input.match });
        yield;
        if (!result.verified || !result.corners) continue;
        const corners = result.corners.map(([x, y]) => project(x, y));
        if (!corners.flat().every(Number.isFinite) || !sharesCenter(corners, input.inputSize)) continue;
        const score = cropScores?.[scoreIndex];
        if (score != null && (similarity === null || score > similarity)) similarity = score;
        if (!best.verified || result.inlierCount > best.inlierCount) {
          best = { ...result, corners: own.verified ? own.corners : corners };
        }
      }
      if (!own.verified && best.verified) alternateOnly = true;
      verifications.set(candidate.object._id, best);
    }
    if (similarity !== null) candidates.push({ ...candidate, similarity, alternateOnly });
  }
  return { candidates: candidates.sort((a, b) => b.similarity - a.similarity), verifications };
}

function* runPartition<T extends PipelineCandidate>(input: PipelineInput<T>): PipelineSteps<T> {
  const { candidates, verifications } = yield* verifyCandidates(input);
  const lastAt = input.visit?.lastConfidentAt;
  const lastGallery = input.visit?.lastConfidentGallery;
  const recentGallery =
    lastAt !== undefined && input.capturedAt >= lastAt && input.capturedAt - lastAt <= GALLERY_TTL_MS;
  const isVerified = (candidate: T) => verifications.get(candidate.object._id)?.verified === true;
  const score = (isRival: (candidate: T, other: T) => boolean) =>
    scoreCandidates(
      candidates.map((candidate) => {
        const verification = verifications.get(candidate.object._id);
        const atVenue = input.venueId !== undefined && candidate.placement?.venueId === input.venueId;
        const candidateGallery = candidate.placement?.gallery;
        const gallery: GalleryRelation =
          recentGallery && lastGallery !== undefined && candidateGallery !== undefined && atVenue
            ? candidateGallery === lastGallery
              ? "same"
              : "different"
            : "unknown";
        const rivals = candidates.filter(
          (other) => other.object._id !== candidate.object._id && isRival(candidate, other),
        );
        return {
          candidate,
          signals: {
            similarity: candidate.similarity,
            runnerUpSimilarity: rivals[0]?.similarity ?? 0,
            atVenue,
            venueKnown: input.venueId !== undefined,
            gallery,
            onView: candidate.placement?.onView ?? null,
            keypointCount: candidate.keypointCount,
            orbInliers: verification?.inlierCount ?? 0,
            homographyValid: verification?.verified ?? false,
            runnerUpInliers: Math.max(
              0,
              ...rivals.map((other) => verifications.get(other.object._id)?.inlierCount ?? 0),
            ),
            objectPenalty: effectiveObjectPenalty(candidate.object),
          },
        };
      }),
      input.config,
    );

  let scored = score(() => true);
  let decision = decide(scored, input.config);
  if (decision.outcome === "miss" && candidates.filter(isVerified).length > 1) {
    // Impressions of one print cancel each other's lead although each matches the photo, so let none of them compete.
    const rescored = score((candidate, other) => !isVerified(candidate) || !isVerified(other));
    const rescue = decide(rescored, input.config);
    if (rescue.outcome === "confident" && rescue.best && isVerified(rescue.best.candidate)) {
      decision = rescue;
      scored = rescored;
    }
  }
  const { best } = decision;
  if (
    decision.outcome === "confident"
    && best?.candidate.object.identityStatus === "established"
    && scored.some(
      (other) =>
        other.candidate.artwork._id !== best.candidate.artwork._id
        && other.eligibleForConfident
        && other.probability >= (input.config ?? DEFAULT_CALIBRATOR).thresholds.confident,
    )
  ) {
    // Geometry can verify copies of a composition without resolving their catalogue identity.
    decision.outcome = "soft";
    best.eligibleForConfident = false;
    best.reasons.push("identity:ambiguous");
  }
  return { decision, verifications };
}

export function runPipeline<T extends PipelineCandidate>(input: PipelineInput<T>): PipelineResult<T> {
  const steps = pipelineSteps(input);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** `runPipeline`, stopping after every feature comparison so that the phone's JS thread can do other work in between. */
export function* pipelineSteps<T extends PipelineCandidate>(input: PipelineInput<T>): PipelineSteps<T> {
  const established = yield* runPartition({
    ...input,
    candidates: input.candidates.filter((c) => c.object.identityStatus === "established"),
  });
  const tentative = yield* runPartition({
    ...input,
    candidates: input.candidates.filter(
      (c) =>
        c.object.identityStatus === "tentative" && input.venueId !== undefined && c.object.ownerId === input.venueId,
    ),
  });
  const verifications = new Map([...established.verifications, ...tentative.verifications]);
  if (
    established.decision.outcome === "confident"
    || established.decision.best?.reasons.includes("identity:ambiguous")
  ) {
    return { ...established, verifications };
  }
  const verified = [tentative.decision.best, ...tentative.decision.runnerUps].filter(
    (c): c is NonNullable<typeof c> =>
      !!c && c.eligibleForConfident && tentative.verifications.get(c.candidate.object._id)?.verified === true,
  );
  const suggestion = decide(verified, input.config);
  if (suggestion.outcome === "miss") return { ...established, verifications };
  // Established candidates stay on the card so a wrong visitor label cannot hide the corpus entry.
  const runnerUps = [...suggestion.runnerUps, established.decision.best, ...established.decision.runnerUps]
    .filter((c): c is NonNullable<typeof c> => c !== null)
    .slice(0, 5);
  return {
    decision: { ...suggestion, outcome: "soft", runnerUps },
    verifications,
  };
}
