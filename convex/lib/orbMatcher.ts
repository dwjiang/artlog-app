import { DESCRIPTOR_BYTES, MAX_KEYPOINTS } from "../../shared/orb/features";
import { type DescriptorMatcher, type Match, MATCH_MAX_DISTANCE, MATCH_RATIO } from "../../shared/orb/match";
import { base64ToBytes } from "./base64";

const REF_OFFSET = MAX_KEYPOINTS * DESCRIPTOR_BYTES;
const RESULT_OFFSET = 2 * REF_OFFSET;

// orbMatcher.wat compiled by wabt. An imported .wasm file would compile at module load, where a failure cannot fall back.
export const MATCHER_WASM =
  "AGFzbQEAAAABCQFgBH9/fH8BfwMCAQAFBAEBAgIHEgIGbWVtb3J5AgAFbWF0Y2gAAAqeAgGbAgIIfwR+IABB6AdLIAFB6AdLcgRAAAtBgPQDIQdBgPoBIAFBBXRqIQYgAEEFdCEAAkADQCAEIABPDQEgBCkDACEMIAQpAwghDSAEKQMQIQ4gBCkDGCEPQYECIQlBgQIhCkF/IQtBgPoBIQUCQANAIAUgBk8NASAMIAUpAwCFeyANIAUpAwiFe3wgDiAFKQMQhXsgDyAFKQMYhXt8fKchCCAIIApJBEAgCCAJSQRAIAkhCiAIIQkgBSELBSAIIQoLCyAFQSBqIQUMAAsLIAkgA0wgCbggAiAKuKJjcQRAIAcgBEEFdjYCACAHIAtBgPoBa0EFdjYCBCAHIAk2AgggB0EMaiEHCyAEQSBqIQQMAAsLIAdBgPQDa0EMbgs=";

type MatcherExports = {
  memory: WebAssembly.Memory;
  match: (queryCount: number, refCount: number, ratio: number, maxDistance: number) => number;
};

/**
 * Same matches in the same order as matchDescriptors, only faster where JavaScript runs without a JIT, as in Convex.
 * If Convex gets a JIT, delete this and use matchDescriptors, which the phone and the fallback already do.
 */
export function createWasmMatcher(): DescriptorMatcher {
  const module = new WebAssembly.Module(base64ToBytes(MATCHER_WASM));
  const { memory, match } = new WebAssembly.Instance(module).exports as MatcherExports;
  const input = new Uint8Array(memory.buffer, 0, RESULT_OFFSET);
  const results = new Int32Array(memory.buffer, RESULT_OFFSET, MAX_KEYPOINTS * 3);
  return (query, ref, { ratio = MATCH_RATIO, maxDistance = MATCH_MAX_DISTANCE } = {}) => {
    input.set(query.descriptors);
    input.set(ref.descriptors, REF_OFFSET);
    const count = match(query.count, ref.count, ratio, maxDistance);
    const matches: Match[] = [];
    for (let i = 0; i < count * 3; i += 3) {
      matches.push({ queryIdx: results[i], refIdx: results[i + 1], distance: results[i + 2] });
    }
    return matches.sort((a, b) => a.distance - b.distance);
  };
}
