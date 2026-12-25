import type { OrbFeatures } from "./features";
import { bitCounts16, DESCRIPTOR_WORDS, descriptorWords } from "./hamming";

export type Match = { queryIdx: number; refIdx: number; distance: number };
export type MatchOptions = {
  ratio?: number;
  maxDistance?: number;
};

export type DescriptorMatcher = (query: OrbFeatures, ref: OrbFeatures, opts?: MatchOptions) => Match[];

// One past the largest 256-bit distance, so a lone reference row always passes the ratio test.
const NO_MATCH = 257;

export const MATCH_RATIO = 0.8;
export const MATCH_MAX_DISTANCE = 64;

export function matchDescriptors(
  query: OrbFeatures,
  ref: OrbFeatures,
  { ratio = MATCH_RATIO, maxDistance = MATCH_MAX_DISTANCE }: MatchOptions = {},
): Match[] {
  // From here up, a best distance is rejected and a second-best always passes the ratio test, so the exact value is moot.
  // One past the limits would do in exact arithmetic; the extra one covers rounding.
  const cap = Math.min(NO_MATCH, Math.max(Math.floor(maxDistance / ratio), maxDistance) + 2);
  const bits = bitCounts16();
  const q = descriptorWords(query);
  const r = descriptorWords(ref);
  const refEnd = ref.count * DESCRIPTOR_WORDS;
  const matches: Match[] = [];

  for (let i = 0; i < query.count; i++) {
    const qWord = i * DESCRIPTOR_WORDS;
    const q0 = q[qWord];
    const q1 = q[qWord + 1];
    const q2 = q[qWord + 2];
    const q3 = q[qWord + 3];
    const q4 = q[qWord + 4];
    const q5 = q[qWord + 5];
    const q6 = q[qWord + 6];
    const q7 = q[qWord + 7];
    let best = cap;
    let second = cap;
    let bestWord = -1;
    // Unrolled and free of calls: without a JIT, a call per pair costs more than the arithmetic it wraps.
    for (let rWord = 0; rWord < refEnd; rWord += DESCRIPTOR_WORDS) {
      let x = q0 ^ r[rWord];
      let y = q1 ^ r[rWord + 1];
      let d = bits[x & 0xffff] + bits[x >>> 16] + bits[y & 0xffff] + bits[y >>> 16];
      x = q2 ^ r[rWord + 2];
      y = q3 ^ r[rWord + 3];
      d += bits[x & 0xffff] + bits[x >>> 16] + bits[y & 0xffff] + bits[y >>> 16];
      if (d >= second) continue;
      x = q4 ^ r[rWord + 4];
      y = q5 ^ r[rWord + 5];
      d += bits[x & 0xffff] + bits[x >>> 16] + bits[y & 0xffff] + bits[y >>> 16];
      if (d >= second) continue;
      x = q6 ^ r[rWord + 6];
      y = q7 ^ r[rWord + 7];
      d += bits[x & 0xffff] + bits[x >>> 16] + bits[y & 0xffff] + bits[y >>> 16];
      if (d < best) {
        second = best;
        best = d;
        bestWord = rWord;
      } else if (d < second) {
        second = d;
      }
    }
    if (bestWord >= 0 && best <= maxDistance && best < ratio * second) {
      matches.push({ queryIdx: i, refIdx: bestWord / DESCRIPTOR_WORDS, distance: best });
    }
  }

  return matches.sort((a, b) => a.distance - b.distance);
}
