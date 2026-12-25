import { describe, expect, it, vi } from "vitest";

import type { Id } from "../_generated/dataModel";
import { harness } from "../test.helpers";
import { limitDevice, limitKey } from "./rateLimits";

describe("rate limits", () => {
  it("rejects the 4th rejection of one work in a day while another work still passes", async () => {
    const t = harness();
    const deviceId = "device1" as Id<"devices">;

    for (let i = 0; i < 3; i++) {
      await t.run((ctx) => limitDevice(ctx, "rejectPerWork", deviceId, "objectA"));
    }
    await expect(t.run((ctx) => limitDevice(ctx, "rejectPerWork", deviceId, "objectA"))).rejects.toMatchObject({
      data: { code: "rate_limited", name: "rejectPerWork" },
    });
    await expect(t.run((ctx) => limitDevice(ctx, "rejectPerWork", deviceId, "objectB"))).resolves.toBeNull();
  });

  it("reports when the caller may retry", async () => {
    const t = harness();
    for (let i = 0; i < 3; i++) {
      await t.run((ctx) => limitKey(ctx, "rejectPerWork", "device2"));
    }

    const error = await t.run((ctx) => limitKey(ctx, "rejectPerWork", "device2")).catch((e) => e);
    expect(error.data.code).toBe("rate_limited");
    expect(error.data.retryAfter).toBeGreaterThan(0);
  });

  it("keys limits per device", async () => {
    const t = harness();
    for (let i = 0; i < 3; i++) {
      await t.run((ctx) => limitKey(ctx, "rejectPerWork", "device3"));
    }
    await expect(t.run((ctx) => limitKey(ctx, "rejectPerWork", "device4"))).resolves.toBeNull();
  });

  it("lets a new phone pull a large journal at once, then holds it to 30 calls a minute", async () => {
    const t = harness();
    const now = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const calls = async (count: number) => {
      for (let i = 0; i < count; i++) await t.run((ctx) => limitKey(ctx, "sync", "new-phone"));
    };
    await calls(60);
    await expect(calls(1)).rejects.toMatchObject({ data: { name: "sync", retryAfter: 2000 } });
    now.mockReturnValue(1_800_000_060_000);
    await calls(30);
    await expect(calls(1)).rejects.toMatchObject({ data: { name: "sync", retryAfter: 2000 } });
    now.mockRestore();
  });
});
