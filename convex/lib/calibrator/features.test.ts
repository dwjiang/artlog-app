import { describe, expect, it } from "vitest";

import pythonFixture from "../../../shared/calibrator/fixtures/calibrator-features.json";
import { type CandidateSignals, FEATURE_NAMES, featurize } from "./features";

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
});
