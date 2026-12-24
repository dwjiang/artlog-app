import { describe, expect, it } from "vitest";

import { DEFAULT_CALIBRATOR } from "./weights";

describe("DEFAULT_CALIBRATOR", () => {
  it("keeps the confident threshold at or above the soft threshold", () => {
    expect(DEFAULT_CALIBRATOR.thresholds.confident).toBeGreaterThanOrEqual(DEFAULT_CALIBRATOR.thresholds.soft);
  });
});
