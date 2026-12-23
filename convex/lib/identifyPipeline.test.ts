import { describe, expect, it } from "vitest";

import model from "../../shared/model/model-version.json";
import { DESCRIPTOR_BYTES, encodeOrbFeatures, KEYPOINT_FLOATS, type OrbFeatures } from "../../shared/orb/features";
import type { Point } from "../../shared/orb/homography";
import { makeSyntheticPair } from "../../shared/orb/test-fixtures";
import type { Id } from "../_generated/dataModel";
import type { LoadedCandidate } from "../identify";
import { featureIndex } from "./calibrator/features";
import { DEFAULT_CALIBRATOR } from "./calibrator/weights";
import { type AlternateCrop, runPipeline } from "./identifyPipeline";
import { newObjectCounters } from "./objectCounters";

const pair = makeSyntheticPair({ count: 120 });
const now = 2_000_000;
const firstFeatures = ({ descriptors, keypoints }: OrbFeatures, count: number): OrbFeatures => ({
  count,
  descriptors: descriptors.slice(0, count * DESCRIPTOR_BYTES),
  keypoints: keypoints.slice(0, count * KEYPOINT_FLOATS),
});
const square = (start: number, side: number): Point[] => [
  [start, start],
  [start + side, start],
  [start + side, start + side],
  [start, start + side],
];

function candidate(id = "one", similarity = 0.99, features?: OrbFeatures): LoadedCandidate {
  const artworkId = `artwork-${id}` as Id<"artworks">;
  const objectId = id as Id<"objects">;
  return {
    similarity,
    runnerUpSimilarity: 0,
    object: {
      identityStatus: "established" as const,
      _id: objectId,
      _creationTime: 0,
      artworkId,
      key: id,
      source: "corpus",
      sourceId: id,
      ...newObjectCounters,
      reverted: false,
    },
    artwork: {
      identityStatus: "established" as const,
      _id: artworkId,
      _creationTime: 0,
      key: id,
      title: id,
      artist: "Artist",
      rightsStatus: "public_domain",
      multiplicity: "unique",
      enrichGeneration: 0,
    },
    placement: {
      identityStatus: "established",
      _id: `placement-${id}` as Id<"placements">,
      _creationTime: 0,
      objectId,
      venueId: "museum" as Id<"museums">,
      gallery: "4",
      onView: true,
      source: "feed",
      confidence: 1,
    },
    keypointCount: features?.count ?? null,
    ...(features ? { ...encodeOrbFeatures(features), inputSize: model.inputSize } : {}),
  };
}

function run(
  candidates: LoadedCandidate[],
  visit?: { lastConfidentGallery?: string; lastConfidentAt?: number },
  query = pair.query,
) {
  return runPipeline({
    query,
    candidates,
    venueId: "museum",
    visit,
    capturedAt: now,
    inputSize: model.inputSize,
  });
}

it("returns a confident match with verified corners for matching features", () => {
  const match = candidate("one", 0.99, pair.ref);
  const result = run([match]);
  expect(result.decision.outcome).toBe("confident");
  expect(result.verifications.get(match.object._id)).toMatchObject({
    verified: true,
  });
  expect(result.verifications.get(match.object._id)?.corners).toHaveLength(4);
});

it("applies combined corpus and rejection penalties through the configured coefficient", () => {
  const config = {
    ...DEFAULT_CALIBRATOR,
    bias: 0,
    weights: DEFAULT_CALIBRATOR.weights.map((_, i) => (i === featureIndex("objectPenalty") ? -3 : 0)),
  };
  const score = (match: LoadedCandidate) =>
    runPipeline({
      query: pair.query,
      candidates: [match],
      venueId: "museum",
      capturedAt: now,
      inputSize: model.inputSize,
      config,
    }).decision.best!;
  const baseline = candidate("one", 0.93, pair.ref);
  const { probability } = score(baseline);
  for (const [corpus, rejection, effective] of [
    [0.3, 0.2, 0.5],
    [0.7, 0.4, 0.8],
    [0.9, 0.2, 0.9],
  ]) {
    const match = candidate("one", 0.93, pair.ref);
    Object.assign(match.object, {
      calibratorPenalty: corpus,
      rejectionPenalty: rejection,
    });
    const best = score(match);
    expect(best.features[featureIndex("objectPenalty")]).toBeCloseTo(effective);
    expect(best.probability).toBeLessThan(probability);
  }
});

it("keeps a highly similar textured candidate soft without a valid homography", () => {
  const empty: OrbFeatures = {
    count: 0,
    descriptors: new Uint8Array(),
    keypoints: new Float32Array(),
  };
  const result = run([candidate("one", 0.99, pair.ref)], undefined, empty);
  expect(result.decision.outcome).toBe("soft");
  expect(result.decision.best?.reasons).toContain("textured:no-homography");
});

it.each([
  [14, "4", 1, 0],
  [16, "4", 0, 0],
  [15, "4", 1, 0],
  [14, "5", 0, 1],
  [-1, "4", 0, 0],
])("uses gallery context from %s minutes ago (%s)", (minutes, gallery, same, different) => {
  const result = run([candidate()], {
    lastConfidentGallery: gallery,
    lastConfidentAt: now - Number(minutes) * 60_000,
  });
  const { features } = result.decision.best!;
  expect(features[featureIndex("gallerySame")]).toBe(same);
  expect(features[featureIndex("galleryDifferent")]).toBe(different);
});

it("treats missing gallery context as unknown", () => {
  const match = candidate();
  match.placement!.gallery = undefined;
  const result = run([match], {
    lastConfidentGallery: "4",
    lastConfidentAt: now,
  });
  expect(result.decision.best!.features[featureIndex("galleryDifferent")]).toBe(0);
  expect(run([candidate()]).decision.best!.features[featureIndex("gallerySame")]).toBe(0);
});

it("does not infer venue agreement from two absent venues", () => {
  const match = candidate();
  match.placement = null;
  const result = runPipeline({
    query: pair.query,
    candidates: [match],
    capturedAt: now,
    inputSize: model.inputSize,
  });
  expect(result.decision.best!.features[featureIndex("atVenue")]).toBe(0);
  expect(result.decision.outcome).toBe("soft");
});

it("verifies only the ten highest-similarity candidates with descriptors without mutating input", () => {
  const candidates = Array.from({ length: 12 }, (_, i) => candidate(String(i), 0.99 - i / 100, pair.ref)).reverse();
  const ids = candidates.map((c) => c.object._id);
  const result = run(candidates);
  expect(result.verifications.size).toBe(10);
  expect(result.verifications.has("10" as Id<"objects">)).toBe(false);
  expect(result.verifications.has("11" as Id<"objects">)).toBe(false);
  expect(candidates.map((c) => c.object._id)).toEqual(ids);
  expect(result.decision.runnerUps).toHaveLength(5);
});

it("uses the strongest different object for the similarity margin", () => {
  const result = run([candidate("one", 0.99), candidate("two", 0.98)]);
  expect(result.decision.best!.features[featureIndex("margin")]).toBeCloseTo(0.01);
  expect(result.decision.outcome).not.toBe("confident");
});

it("leads each candidate's inliers over the best other verified candidate", () => {
  const blank: OrbFeatures = { count: 0, descriptors: new Uint8Array(), keypoints: new Float32Array() };
  const result = run([candidate("look-alike", 0.97, blank), candidate("painting", 0.95, pair.ref)]);
  const lead = (id: string) =>
    [result.decision.best!, ...result.decision.runnerUps].find((s) => s.candidate.object._id === id)!.features[
      featureIndex("inlierLead")
    ];
  const inliers = result.verifications.get("painting" as Id<"objects">)!.inlierCount;
  expect(inliers).toBeGreaterThan(15);
  expect(lead("painting")).toBeCloseTo(Math.log1p(inliers));
  expect(lead("look-alike")).toBeCloseTo(-Math.log1p(inliers));
});

it("marks the venue as known only when the scan has one", () => {
  expect(run([candidate()]).decision.best!.features[featureIndex("venueKnown")]).toBe(1);
  const away = runPipeline({
    query: pair.query,
    candidates: [candidate()],
    capturedAt: now,
    inputSize: model.inputSize,
  });
  expect(away.decision.best!.features[featureIndex("venueKnown")]).toBe(0);
});

it("returns a miss with no candidates", () => {
  expect(run([]).decision).toMatchObject({
    outcome: "miss",
    best: null,
    runnerUps: [],
  });
});

it("caps verified tentative identities at soft and isolates established confidence from their count and scores", () => {
  const established = candidate("corpus", 0.99, pair.ref);
  const tentative = Array.from({ length: 40 }, (_, i) => {
    const entry = candidate(`visitor-${i}`, 0.999, pair.ref);
    entry.object.identityStatus = "tentative";
    entry.object.ownerId = "museum" as Id<"museums">;
    return entry;
  });
  const baseline = run([established]);
  const together = run([...tentative, established]);
  expect(together.decision.outcome).toBe("confident");
  expect(together.decision.best?.candidate.object._id).toBe(established.object._id);
  expect(together.decision.best?.probability).toBe(baseline.decision.best?.probability);
  expect(run([tentative[0]]).decision.outcome).toBe("soft");
});

it("keeps established soft candidates as runner-ups behind a verified tentative suggestion", () => {
  const corpus = candidate("corpus", 0.99);
  const visitor = candidate("visitor", 0.98, pair.ref);
  visitor.object.identityStatus = "tentative";
  visitor.object.ownerId = "museum" as Id<"museums">;
  expect(run([corpus]).decision.outcome).toBe("soft");
  const result = run([corpus, visitor]);
  expect(result.decision.outcome).toBe("soft");
  expect(result.decision.best?.candidate.object._id).toBe(visitor.object._id);
  expect(result.decision.runnerUps.map((c) => c.candidate.object._id)).toEqual([corpus.object._id]);
});

it("requires visual verification and the same museum for a tentative candidate", () => {
  const entry = candidate("visitor", 0.999, pair.ref);
  entry.object.identityStatus = "tentative";
  entry.object.ownerId = "museum" as Id<"museums">;
  expect(run([entry]).decision.outcome).toBe("soft");
  entry.object.ownerId = "elsewhere" as Id<"museums">;
  expect(run([entry]).decision.best).toBeNull();
  entry.object.ownerId = "museum" as Id<"museums">;
  entry.descriptors = undefined;
  entry.keypoints = undefined;
  expect(run([entry]).decision.best).toBeNull();
});

it.each([false, true])(
  "keeps two independently confident artwork identities soft regardless of retrieval order (%s)",
  (reverse) => {
    const candidates = [candidate("original", 0.99, pair.ref), candidate("copy", 0.99, pair.ref)];
    for (const entry of candidates) expect(run([entry]).decision.outcome).toBe("confident");
    const result = run(reverse ? candidates.reverse() : candidates);
    expect(result.decision.best?.probability).toBeGreaterThanOrEqual(DEFAULT_CALIBRATOR.thresholds.confident);
    expect(result.decision.runnerUps[0].probability).toBeGreaterThanOrEqual(DEFAULT_CALIBRATOR.thresholds.confident);
    expect(result.decision.outcome).toBe("soft");
  },
);

it("keeps confidence when verified objects represent the same artwork identity", () => {
  const first = candidate("first-object", 0.99, pair.ref);
  const second = candidate("second-object", 0.99, pair.ref);
  second.artwork._id = first.artwork._id;
  second.object.artworkId = first.artwork._id;
  const result = run([first, second]);
  expect(result.decision.outcome).toBe("confident");
});

it("keeps ambiguous established artworks ahead of a tentative visitor identity", () => {
  const visitor = candidate("visitor", 0.999, pair.ref);
  visitor.object.identityStatus = "tentative";
  visitor.object.ownerId = "museum" as Id<"museums">;
  const result = run([candidate("original", 0.99, pair.ref), candidate("copy", 0.99, pair.ref), visitor]);
  expect(result.decision.outcome).toBe("soft");
  expect(result.decision.best?.candidate.object._id).toBe("original");
  expect(result.decision.runnerUps.map((entry) => entry.candidate.object._id)).toContain("copy");
});

it("keeps confidence when another verified artwork falls below the confidence threshold", () => {
  const result = run([candidate("correct", 0.99, pair.ref), candidate("weak-copy", 0.1, pair.ref)]);
  expect(result.verifications.get("weak-copy" as Id<"objects">)?.verified).toBe(true);
  expect(result.decision.runnerUps[0].probability).toBeLessThan(DEFAULT_CALIBRATOR.thresholds.confident);
  expect(result.decision.outcome).toBe("confident");
});

it.each([0, 40])("requires geometry before suggesting a low-texture tentative artwork (%s keypoints)", (count) => {
  const { ref } = makeSyntheticPair({ seed: 114, count });
  const empty: OrbFeatures = { count: 0, descriptors: new Uint8Array(), keypoints: new Float32Array() };
  const entry = candidate("visitor", 0.99, ref);
  entry.object.identityStatus = "tentative";
  entry.object.ownerId = "museum" as Id<"museums">;
  const result = run([entry], undefined, empty);
  expect(result.verifications.get(entry.object._id)?.verified).toBe(false);
  expect(result.decision.outcome).toBe("miss");
  expect(result.decision.best).toBeNull();
});

it("suggests a low-texture tentative artwork when its geometry verifies", () => {
  const lowTexture = makeSyntheticPair({ seed: 115, count: 40 });
  const entry = candidate("visitor", 0.99, lowTexture.ref);
  entry.object.identityStatus = "tentative";
  entry.object.ownerId = "museum" as Id<"museums">;
  const result = run([entry], undefined, lowTexture.query);
  expect(result.verifications.get(entry.object._id)?.verified).toBe(true);
  expect(result.decision.outcome).toBe("soft");
  expect(result.decision.best?.candidate.object._id).toBe(entry.object._id);
});

it("preserves the established low-texture confidence rule without query geometry", () => {
  const empty: OrbFeatures = { count: 0, descriptors: new Uint8Array(), keypoints: new Float32Array() };
  const result = run([candidate("established", 0.99, empty)], undefined, empty);
  expect(result.verifications.get("established" as Id<"objects">)?.verified).toBe(false);
  expect(result.decision.outcome).toBe("confident");
});

describe("several impressions of one print", () => {
  const print = makeSyntheticPair({ count: 380 });
  const blank: OrbFeatures = { count: 0, descriptors: new Uint8Array(), keypoints: new Float32Array() };
  /** The scan has no museum, so only the photo tells the works apart. */
  const away = (candidates: LoadedCandidate[], query = print.query) =>
    runPipeline({
      query,
      candidates: candidates.map((entry) => ({ ...entry, placement: null })),
      capturedAt: now,
      inputSize: model.inputSize,
    }).decision;
  const others = [0.62, 0.6].map((similarity, i) => candidate(`other-${i}`, similarity, blank));
  const impressions = [0.9, 0.899, 0.898].map((similarity, i) => candidate(`impression-${i}`, similarity, print.ref));

  it("offers them as possible matches although none leads the others", () => {
    expect(away([impressions[0], ...others]).outcome).toBe("confident");
    const decision = away([...impressions, ...others]);
    expect(decision.outcome).toBe("soft");
    expect(decision.best?.candidate.object._id).toBe("impression-0");
    expect(decision.best?.reasons).toContain("identity:ambiguous");
    expect(decision.runnerUps.slice(0, 2).map((entry) => entry.candidate.object._id)).toEqual([
      "impression-1",
      "impression-2",
    ]);
  });

  it("names the work when they are catalogued as one artwork", () => {
    const { artwork } = impressions[0];
    const decision = away([...impressions.map((entry) => ({ ...entry, artwork })), ...others]);
    expect(decision.outcome).toBe("confident");
    expect(decision.best?.candidate.artwork._id).toBe(artwork._id);
  });

  it("keeps a rescued artwork confident when a different verified work falls below threshold", () => {
    const partial = (matches: number) => {
      const { ref } = makeSyntheticPair({ count: 380, seed: 88 });
      const shared = firstFeatures(print.ref, matches);
      ref.descriptors.set(shared.descriptors);
      ref.keypoints.set(shared.keypoints);
      return ref;
    };
    const copies = impressions.map((entry) => ({ ...entry, artwork: impressions[0].artwork }));
    const result = away([...copies, candidate("weak", 0.5, partial(16)), candidate("other", 0.62, partial(12))]);
    const weak = result.runnerUps.find(({ candidate }) => candidate.object._id === "weak")!;
    expect(weak.features[featureIndex("homographyValid")]).toBe(1);
    expect(weak.probability).toBeLessThan(DEFAULT_CALIBRATOR.thresholds.confident);
    expect(result.best?.features[featureIndex("margin")]).toBeCloseTo(0.9 - 0.62);
    expect(result.outcome).toBe("confident");
  });

  it("stays a miss when none of them would match alone", () => {
    const fewMatches = firstFeatures(pair.query, 20);
    const faint = impressions.map((_, i) => candidate(String(i), 0.3 - i / 1000, pair.ref));
    // Too few matches to verify, but enough to rival a weak one.
    const rival = candidate("rival", 0.3, firstFeatures(pair.ref, 80));
    expect(away([faint[0], rival], fewMatches).best?.features[featureIndex("homographyValid")]).toBe(1);
    expect(away([faint[0], rival], fewMatches).outcome).toBe("miss");
    expect(away([...faint, rival], fewMatches).outcome).toBe("miss");
  });
});

describe("other crops of the photo", () => {
  const blank: OrbFeatures = { count: 0, descriptors: new Uint8Array(), keypoints: new Float32Array() };
  const wide = square(-512, 2048);
  const verify = (query: OrbFeatures, alternates?: AlternateCrop[]) => {
    const match = candidate("one", 0.99, pair.ref);
    const result = runPipeline({
      query,
      alternates,
      candidates: [match],
      venueId: "museum",
      capturedAt: now,
      inputSize: model.inputSize,
    });
    return { outcome: result.decision.outcome, ...result.verifications.get(match.object._id)! };
  };

  it("verifies a work only another crop shows, placing its corners in the scan's own crop", () => {
    const { corners } = verify(pair.query);
    expect(verify(blank).outcome).toBe("soft");
    const result = verify(blank, [
      { features: blank, square: wide },
      { features: pair.query, square: wide },
    ]);
    expect(result).toMatchObject({ outcome: "confident", verified: true });
    for (const [i, [x, y]] of corners!.entries()) {
      expect(result.corners![i][0]).toBeCloseTo(x * 4 - 512, 3);
      expect(result.corners![i][1]).toBeCloseTo(y * 4 - 512, 3);
    }
  });

  it("counts the stronger crop's inliers but keeps corners the scan's own crop verified", () => {
    const part = firstFeatures(pair.query, 94);
    const own = verify(part);
    expect(own.verified).toBe(true);
    const result = verify(part, [{ features: pair.query, square: wide }]);
    expect(result.inlierCount).toBe(verify(pair.query).inlierCount);
    expect(result.inlierCount).toBeGreaterThan(own.inlierCount);
    expect(result.corners).toEqual(own.corners);
  });

  it("ignores a painting the photo shows beside the scanned one", () => {
    const beside = wide.map(([x, y]): Point => [x + 1400, y]);
    expect(verify(blank, [{ features: pair.query, square: beside }])).toMatchObject({
      outcome: "soft",
      verified: false,
    });
  });

  it.each([undefined, { x: 176, y: 0, width: 160, height: 512 }])(
    "rejects a neighboring portrait visible only in the padding (bounds %j)",
    (contentBounds) => {
      // Two 100 × 320 portraits in a 512 px photo. Only the left portrait (x=206..306) was selected.
      const { ref, query, truth } = makeSyntheticPair({ count: 120, outlierFraction: 0 });
      for (const [i, j] of truth.correspondences) {
        const x = 176 + ref.keypoints[i * KEYPOINT_FLOATS] * (160 / 512);
        ref.keypoints[i * KEYPOINT_FLOATS] = x;
        query.keypoints[j * KEYPOINT_FLOATS] = 318 + (x - 176) * (320 / 512);
        query.keypoints[j * KEYPOINT_FLOATS + 1] = 96 + ref.keypoints[i * KEYPOINT_FLOATS + 1] * (320 / 512);
      }
      const match = candidate("right", 0.9, ref);
      expect(run([match], undefined, query).decision.outcome).toBe("confident");
      const result = runPipeline({
        query: blank,
        candidates: [match],
        capturedAt: now,
        inputSize: 512,
        contentBounds,
        alternates: [{ features: query, square: square(-153.6, 819.2) }],
      });
      expect(result.verifications.get(match.object._id)?.verified).toBe(false);
      expect(result.decision.outcome).not.toBe("confident");
    },
  );

  it("uses only the overlapping alternate's score, even when a rejected alternate ranks higher", () => {
    const match = { ...candidate("one", 0.98, pair.ref), cropScores: [null, 0.98, 0.76] };
    const result = runPipeline({
      query: blank,
      candidates: [match],
      capturedAt: now,
      inputSize: 512,
      alternates: [
        { features: pair.query, square: square(600, 512) },
        { features: pair.query, square: wide },
      ],
    });
    expect(result.decision.outcome).toBe("confident");
    expect(result.decision.best?.candidate.similarity).toBe(0.76);
  });

  it("checks the primary winner even when off-target hits fill the verification budget", () => {
    const match = { ...candidate("primary", 0.76, pair.ref), cropScores: [0.76, null] };
    const other = makeSyntheticPair({ count: 120, seed: 2 });
    const extras = Array.from({ length: 10 }, (_, i) => ({
      ...candidate(String(i), 0.8, other.ref),
      cropScores: [null, 0.8],
    }));
    const result = runPipeline({
      query: pair.query,
      candidates: [...extras, match, candidate("second", 0.61, other.ref)],
      capturedAt: now,
      inputSize: 512,
      alternates: [{ features: other.query, square: square(600, 512) }],
    });
    expect(result.decision.outcome).toBe("confident");
    expect(result.decision.best?.candidate.object._id).toBe("primary");
    expect(result.verifications.size).toBe(10);
  });

  it("drops alternate-only hits without geometry before computing the primary margin", () => {
    const match = { ...candidate("one", 0.9, pair.ref), cropScores: [0.9, null] };
    const other = { ...candidate("two", 0.99), cropScores: [null, 0.99] };
    const result = runPipeline({
      query: pair.query,
      candidates: [match, other],
      capturedAt: now,
      inputSize: 512,
      alternates: [{ features: blank, square: wide }],
    });
    expect(result.decision.best?.features[featureIndex("margin")]).toBeCloseTo(0.9);
    expect(result.decision.runnerUps).toEqual([]);
  });

  it("accepts a painting that fills only part of the scan's own crop, such as a phone screen", () => {
    const onScreen = square(150, 160);
    expect(verify(blank, [{ features: pair.query, square: onScreen }])).toMatchObject({ verified: true });
  });

  it("ignores a crop without a place in the scan's own", () => {
    expect(verify(blank, [{ features: pair.query, square: square(256, 0) }]).verified).toBe(false);
  });
});
