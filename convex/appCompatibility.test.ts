import { expect, it } from "vitest";

import { api, internal } from "./_generated/api";
import { harness } from "./test.helpers";

it("allows unauthenticated startup checks and defaults to no minimum", async () => {
  const t = harness();
  expect(await t.query(api.appCompatibility.get, {})).toBeNull();
  expect(await t.query(api.appCompatibility.raises, {})).toEqual([]);
});

it("only raises the minimum and records when each raise happened", async () => {
  const t = harness();
  expect(await t.mutation(internal.appCompatibility.raiseMinimum, { build: "31" })).toBe("31");
  expect(await t.mutation(internal.appCompatibility.raiseMinimum, { build: "1.0" })).toBe("31");
  expect(await t.mutation(internal.appCompatibility.raiseMinimum, { build: "31" })).toBe("31");
  expect(await t.mutation(internal.appCompatibility.raiseMinimum, { build: "33" })).toBe("33");
  expect(await t.query(api.appCompatibility.get, {})).toBe("33");
  const raises = await t.query(api.appCompatibility.raises, {});
  expect(raises.map((raise) => raise.build)).toEqual(["31", "33"]);
  expect(raises[0].raisedAt).toBeLessThan(raises[1].raisedAt);
});

it("rejects a build the app cannot compare", async () => {
  const t = harness();
  await expect(t.mutation(internal.appCompatibility.raiseMinimum, { build: "latest" })).rejects.toThrow(
    "Invalid iOS build latest",
  );
  expect(await t.query(api.appCompatibility.get, {})).toBeNull();
});
