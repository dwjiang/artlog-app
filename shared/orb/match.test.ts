import { DESCRIPTOR_BYTES, decodeOrbFeatures, type OrbFeatures } from "./features";
import fixture from "./fixtures/orb-features-v1.json";
import { mulberry32 } from "./homography";
import { type Match, matchDescriptors, type MatchOptions } from "./match";
import { featuresFromDescriptors, makeRandomFeatures, makeSyntheticPair, withFlippedBits } from "./test-fixtures";

const bits = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);

const decodeBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer;

const rows = ({ count, descriptors }: OrbFeatures) =>
  Array.from({ length: count }, (_, i) => descriptors.subarray(i * DESCRIPTOR_BYTES, (i + 1) * DESCRIPTOR_BYTES));

function fullDistance(a: Uint8Array, b: Uint8Array): number {
  let distance = 0;
  for (let i = 0; i < DESCRIPTOR_BYTES; i++) {
    for (let x = a[i] ^ b[i]; x; x &= x - 1) distance++;
  }
  return distance;
}

// The contract in its plainest form: every pair measured in full, first closest row wins, stable sort by distance.
function exhaustiveMatches(query: OrbFeatures, ref: OrbFeatures, { ratio = 0.8, maxDistance = 64 }: MatchOptions = {}) {
  const refRows = rows(ref);
  const matches: Match[] = [];
  rows(query).forEach((row, queryIdx) => {
    const distances = refRows.map((refRow) => fullDistance(row, refRow));
    const distance = Math.min(...distances);
    const refIdx = distances.indexOf(distance);
    const second = Math.min(257, ...distances.filter((_, j) => j !== refIdx));
    if (distance <= maxDistance && distance < ratio * second) matches.push({ queryIdx, refIdx, distance });
  });
  return matches.sort((a, b) => a.distance - b.distance);
}

function withRandomFlips(rand: () => number, descriptor: Uint8Array, count: number): Uint8Array {
  const order = bits(0, 256).map((bit) => [rand(), bit]);
  return withFlippedBits(
    descriptor,
    order
      .sort(([a], [b]) => a - b)
      .slice(0, count)
      .map(([, bit]) => bit),
  );
}

describe("matchDescriptors", () => {
  it("recovers most true correspondences on a synthetic pair with few false matches", () => {
    const { ref, query, truth } = makeSyntheticPair({ seed: 3 });
    const truthByQuery = new Map(truth.correspondences.map(([refIdx, queryIdx]) => [queryIdx, refIdx]));

    const matches = matchDescriptors(query, ref);

    const correct = matches.filter((m) => truthByQuery.get(m.queryIdx) === m.refIdx).length;
    expect(correct / truth.correspondences.length).toBeGreaterThanOrEqual(0.7);
    expect((matches.length - correct) / matches.length).toBeLessThanOrEqual(0.05);
  });

  it("returns matches sorted by ascending distance", () => {
    const { ref, query } = makeSyntheticPair({ seed: 4, count: 50 });

    const distances = matchDescriptors(query, ref).map((m) => m.distance);

    expect(distances.length).toBeGreaterThan(0);
    expect(distances).toEqual([...distances].sort((a, b) => a - b));
  });

  it("rejects a match whose second-best candidate is nearly as close", () => {
    const rand = mulberry32(5);
    const q = makeRandomFeatures(rand, 1, 512).descriptors;
    const ref = featuresFromDescriptors([withFlippedBits(q, bits(0, 8)), withFlippedBits(q, bits(100, 9))]);
    const query = featuresFromDescriptors([q]);

    expect(matchDescriptors(query, ref)).toEqual([]);
    expect(matchDescriptors(query, ref, { ratio: 0.95 })).toEqual([{ queryIdx: 0, refIdx: 0, distance: 8 }]);
  });

  it("accepts a lone reference descriptor and drops matches beyond maxDistance", () => {
    const rand = mulberry32(6);
    const q = makeRandomFeatures(rand, 1, 512).descriptors;
    const query = featuresFromDescriptors([q]);
    const at64 = featuresFromDescriptors([withFlippedBits(q, bits(0, 64))]);
    const at65 = featuresFromDescriptors([withFlippedBits(q, bits(0, 65))]);

    expect(matchDescriptors(query, at64)).toEqual([{ queryIdx: 0, refIdx: 0, distance: 64 }]);
    expect(matchDescriptors(query, at65)).toEqual([]);
  });

  // 66 / 0.55 rounds to just under 120, and 0.55 * 120 rounds to exactly 66.
  it("keeps a match at maxDistance with a far runner-up when the ratio limit rounds", () => {
    const rand = mulberry32(7);
    const q = makeRandomFeatures(rand, 1, 512).descriptors;
    const query = featuresFromDescriptors([q]);
    const ref = featuresFromDescriptors([withFlippedBits(q, bits(0, 66)), withFlippedBits(q, bits(0, 121))]);

    expect(matchDescriptors(query, ref, { ratio: 0.55, maxDistance: 66 })).toEqual([
      { queryIdx: 0, refIdx: 0, distance: 66 },
    ]);
  });

  it("measures distances over all 256 bits", () => {
    const anyDistance = { ratio: 1, maxDistance: 256 };
    const base = new Uint8Array(32).fill(0x3c);
    const query = featuresFromDescriptors([base]);
    const distanceTo = (row: Uint8Array) =>
      matchDescriptors(query, featuresFromDescriptors([row]), anyDistance).map((m) => m.distance);

    expect(distanceTo(base)).toEqual([0]);
    expect(distanceTo(withFlippedBits(base, bits(0, 256)))).toEqual([256]);
    for (const bit of bits(0, 256)) expect(distanceTo(withFlippedBits(base, [bit]))).toEqual([1]);
  });

  describe("finds the same matches in the same order as an exhaustive search", () => {
    const options: MatchOptions[] = [
      {},
      { ratio: 0.95 },
      { ratio: 1.3 },
      { maxDistance: 100 },
      { maxDistance: 20 },
      { ratio: 0.7, maxDistance: 50 },
      { ratio: 1, maxDistance: 256 },
    ];

    it.each(options)("for random descriptors with noisy copies, %j", (opts) => {
      const { ref, query } = makeSyntheticPair({ seed: 10, count: 100 });

      const expected = exhaustiveMatches(query, ref, opts);

      expect(expected.length).toBeGreaterThan(0);
      expect(matchDescriptors(query, ref, opts)).toEqual(expected);
    });

    // Two copies of each query row at 0-100 flipped bits put best and runner-up on both sides of most cutoffs.
    it.each(options)("for runners-up around the distance limits, %j", (opts) => {
      const rand = mulberry32(11);
      const query = makeRandomFeatures(rand, 150, 512);
      const ref = featuresFromDescriptors(
        rows(query).flatMap((row) => [0, 1].map(() => withRandomFlips(rand, row, Math.floor(rand() * 101)))),
      );

      const expected = exhaustiveMatches(query, ref, opts);

      expect(expected.length).toBeGreaterThan(0);
      expect(matchDescriptors(query, ref, opts)).toEqual(expected);
    });

    it("for many equal distances", () => {
      const rand = mulberry32(12);
      const mostlyEqualRows = () =>
        featuresFromDescriptors(
          rows(makeRandomFeatures(rand, 120, 512)).map((row) => row.map((v, i) => (i < 3 ? v & 7 : 0))),
        );
      const query = mostlyEqualRows();
      const ref = mostlyEqualRows();
      // Above 1, the ratio test accepts a tied best, so the winning row and the order both show.
      const opts = { ratio: 1.3 };

      const expected = exhaustiveMatches(query, ref, opts);

      expect(expected.length).toBeGreaterThan(0);
      expect(matchDescriptors(query, ref, opts)).toEqual(expected);
    });

    it("for descriptors of a real painting", () => {
      const rand = mulberry32(13);
      const ref = decodeOrbFeatures(decodeBase64(fixture.descriptorsBase64), decodeBase64(fixture.keypointsBase64));
      const query = featuresFromDescriptors(
        rows(ref).map((row) => withRandomFlips(rand, row, Math.floor(rand() * 60))),
      );

      const expected = exhaustiveMatches(query, ref);

      expect(expected.length).toBeGreaterThan(0);
      expect(matchDescriptors(query, ref)).toEqual(expected);
    });
  });

  it("returns no matches when either side is empty", () => {
    const rand = mulberry32(8);
    const some = makeRandomFeatures(rand, 10, 512);
    const none = makeRandomFeatures(rand, 0, 512);

    expect(matchDescriptors(none, some)).toEqual([]);
    expect(matchDescriptors(some, none)).toEqual([]);
  });

  it("matches 500×500 descriptors within the time budget", () => {
    const rand = mulberry32(9);
    const query = makeRandomFeatures(rand, 500, 512);
    const ref = makeRandomFeatures(rand, 500, 512);
    matchDescriptors(query, ref);

    const start = performance.now();
    matchDescriptors(query, ref);
    const elapsed = performance.now() - start;

    console.log(`500×500 ORB match: ${elapsed.toFixed(1)} ms`);
    expect(elapsed).toBeLessThan(150);
  });
});
