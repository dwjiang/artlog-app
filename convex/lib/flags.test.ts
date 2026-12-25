import { afterEach, describe, expect, it, vi } from "vitest";

import { isEnabled } from "./flags";

afterEach(() => vi.unstubAllEnvs());

describe("feature flags", () => {
  it("falls back to the default for unrecognized values", () => {
    vi.stubEnv("FLAG_LABEL_FLOW", "maybe");
    expect(isEnabled("labelFlow")).toBe(true);
  });
});
