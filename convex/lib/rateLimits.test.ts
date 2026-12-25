import { describe, expect, it } from "vitest";

import { harness } from "../test.helpers";
import { limitKey } from "./rateLimits";

describe("rate limits", () => {
  it("reports when the caller may retry", async () => {
    const t = harness();
    for (let i = 0; i < 3; i++) {
      await t.run((ctx) => limitKey(ctx, "rejectPerWork", "device2"));
    }

    const error = await t.run((ctx) => limitKey(ctx, "rejectPerWork", "device2")).catch((e) => e);
    expect(error.data.code).toBe("rate_limited");
    expect(error.data.retryAfter).toBeGreaterThan(0);
  });
});
