import { describe, expect, it } from "vitest";

import pythonFixture from "../../../shared/calibrator/fixtures/calibrator-features.json";
import { type CandidateSignals, FEATURE_NAMES, featurize } from "./features";

const zeroSignals: CandidateSignals = {
  similarity: 0,
  runnerUpSimilarity: 0,
  atVenue: false,
  venueKnown: false,
  gallery: "unknown",
  onView: null,
  keypointCount: 0,
  orbInliers: 0,
  homographyValid: false,
  runnerUpInliers: 0,
  objectPenalty: 0,
};

function single(overrides: Partial<CandidateSignals>): Float64Array {
  return featurize({ ...zeroSignals, ...overrides });
}

describe("featurize", () => {
  it("matches every feature emitted by the Python training job", () => {
    expect(pythonFixture).toHaveLength(12);
    for (const row of pythonFixture) {
      const actual = featurize(row.signals as CandidateSignals);
      expect(row.expectedFeatures).toHaveLength(FEATURE_NAMES.length);
      row.expectedFeatures.forEach((expected, i) => {
        expect(actual[i], FEATURE_NAMES[i]).toBeCloseTo(expected, 12);
      });
    }
  });

  it("throws RangeError on non-finite or negative inputs", () => {
    expect(() => single({ similarity: Number.NaN })).toThrow(RangeError);
    expect(() => single({ runnerUpSimilarity: Number.POSITIVE_INFINITY })).toThrow(RangeError);
    expect(() => single({ keypointCount: Number.NaN })).toThrow(RangeError);
    expect(() => single({ orbInliers: -1 })).toThrow(RangeError);
    expect(() => single({ runnerUpInliers: -1 })).toThrow(RangeError);
    expect(() => single({ objectPenalty: Number.NaN })).toThrow(RangeError);
  });
});
