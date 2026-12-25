import { applyHomography } from "./homography";
import { makeSyntheticPair } from "./test-fixtures";
import { verifyOrb } from "./verify";

const inputSize = 512;

describe("verifyOrb", () => {
  it("verifies a synthetic positive pair and projects the corners within 3 px of the truth", () => {
    const { ref, query, truth } = makeSyntheticPair({ seed: 11, inputSize });

    const result = verifyOrb(query, ref, { inputSize, seed: 1 });

    expect(result.verified).toBe(true);
    expect(result.inlierCount).toBeGreaterThanOrEqual(15);
    expect(result.homography).toHaveLength(9);
    const expected = [
      [0, 0],
      [inputSize, 0],
      [inputSize, inputSize],
      [0, inputSize],
    ].map(([x, y]) => applyHomography(truth.H, x, y));
    result.corners!.forEach(([x, y], i) => {
      expect(Math.hypot(x - expected[i][0], y - expected[i][1])).toBeLessThan(3);
    });
  });

  it("verifies an invertible perspective transform with a singular affine submatrix", () => {
    const { ref, query } = makeSyntheticPair({
      seed: 113,
      count: 120,
      noiseSigma: 0,
      bitFlipFraction: 0,
      outlierFraction: 0,
      homography: [0, 0, 500, 0, -1, 512, 0.001, 0, 1],
    });
    const result = verifyOrb(query, ref, { inputSize });
    expect(result.inlierCount).toBe(120);
    expect(result.verified).toBe(true);
  });

  it("rejects a mirrored homography even with many inliers", () => {
    const mirrored = [-1, 0, inputSize, 0, 1, 0, 0, 0, 1];
    const { ref, query } = makeSyntheticPair({
      seed: 15,
      inputSize,
      homography: mirrored,
    });

    const result = verifyOrb(query, ref, { inputSize });

    expect(result.inlierCount).toBeGreaterThanOrEqual(15);
    expect(result.verified).toBe(false);
  });

  it("rejects a homography whose projected quad is too small", () => {
    const shrunk = [0.1, 0, 0, 0, 0.1, 0, 0, 0, 1];
    const { ref, query } = makeSyntheticPair({
      seed: 16,
      inputSize,
      homography: shrunk,
    });

    const result = verifyOrb(query, ref, { inputSize });

    expect(result.inlierCount).toBeGreaterThanOrEqual(15);
    expect(result.verified).toBe(false);
  });

  it("honours minInliers", () => {
    const { ref, query } = makeSyntheticPair({ seed: 17, inputSize });

    const strict = verifyOrb(query, ref, { inputSize, minInliers: 10_000 });
    const lenient = verifyOrb(query, ref, { inputSize, minInliers: 4 });

    expect(strict.verified).toBe(false);
    expect(lenient.verified).toBe(true);
    expect(strict.inlierCount).toBe(lenient.inlierCount);
  });
});
