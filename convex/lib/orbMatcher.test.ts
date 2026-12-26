import { expect, it } from "vitest";
import loadWabt from "wabt";

import type { OrbFeatures } from "../../shared/orb/features";
import { mulberry32 } from "../../shared/orb/homography";
import { matchDescriptors, type MatchOptions } from "../../shared/orb/match";
import { makeRandomFeatures, makeSyntheticPair } from "../../shared/orb/test-fixtures";
import { bytesToBase64 } from "./base64";
import { createWasmMatcher, MATCHER_WASM } from "./orbMatcher";
import wat from "./orbMatcher.wat?raw";

it("embeds the module that wabt builds from orbMatcher.wat", async () => {
  const wabt = await loadWabt();
  const { buffer } = wabt.parseWat("orbMatcher.wat", wat).toBinary({});
  expect(bytesToBase64(buffer)).toBe(MATCHER_WASM);
});

it("returns the JavaScript matcher's matches in the same order when one instance is reused", () => {
  const match = createWasmMatcher();
  const expectSame = (query: OrbFeatures, ref: OrbFeatures, opts?: MatchOptions) =>
    expect(match(query, ref, opts)).toEqual(matchDescriptors(query, ref, opts));
  const random = mulberry32(3);
  for (const n of [0, 1, 2, 500, 1000]) {
    for (const m of [0, 1, 2, 500, 1000]) {
      expectSame(makeRandomFeatures(random, n, 512), makeRandomFeatures(random, m, 512));
    }
  }
  const { query, ref } = makeSyntheticPair({ count: 375 });
  for (const opts of [{}, { ratio: 0.95 }, { ratio: 1.3 }, { maxDistance: 0 }, { maxDistance: 256 }]) {
    expectSame(query, ref, opts);
  }
  for (let i = 0; i < 10; i++) {
    const tied = [makeRandomFeatures(random, 120, 512), makeRandomFeatures(random, 120, 512)] as const;
    for (const { descriptors } of tied) {
      descriptors.set(descriptors.map((byte, j) => (j % 32 < 3 ? byte & 7 : 0)));
    }
    expectSame(...tied);
  }
});
