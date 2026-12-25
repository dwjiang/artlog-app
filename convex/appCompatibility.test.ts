import { afterEach, expect, it, vi } from "vitest";

import model from "../shared/model/model-version.json";
import { api, internal } from "./_generated/api";
import { harness } from "./test.helpers";

afterEach(() => vi.unstubAllEnvs());

it("checks recognition before sign-in even when no build minimum is set", async () => {
  vi.stubEnv("SUPPORTED_MODEL_VERSIONS", undefined);
  vi.stubEnv("APP_FEATURES_OFF", undefined);
  const t = harness();
  expect(await t.query(api.appCompatibility.check, { modelVersion: model.modelVersion })).toEqual({
    minimum: null,
    modelSupported: true,
    off: [],
  });
  expect(await t.query(api.appCompatibility.check, { modelVersion: "retired" })).toEqual({
    minimum: null,
    modelSupported: false,
    off: [],
  });
});

it("uses the same version list as identification and preserves the build-only lookup", async () => {
  vi.stubEnv("SUPPORTED_MODEL_VERSIONS", "model-a, model-b");
  const t = harness();
  await t.mutation(internal.appCompatibility.raiseMinimum, { build: "31" });
  expect(await t.query(api.appCompatibility.check, { modelVersion: "model-b" })).toEqual({
    minimum: "31",
    modelSupported: true,
    off: [],
  });
  expect(await t.query(api.appCompatibility.get, {})).toBe("31");
});

it.each([
  ["guideStreaming", ["guideStreaming"]],
  [" guideStreaming , ,modelLoadAhead,", ["guideStreaming", "modelLoadAhead"]],
  ["", []],
])("lists the app features that %j switches off without changing the requirements", async (configured, off) => {
  vi.stubEnv("APP_FEATURES_OFF", configured);
  const t = harness();
  expect(await t.query(api.appCompatibility.check, { modelVersion: model.modelVersion })).toEqual({
    minimum: null,
    modelSupported: true,
    off,
  });
});

it("only raises the minimum and records when each raise happened", async () => {
  const t = harness();
  expect(await t.query(api.appCompatibility.raises, {})).toEqual([]);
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
