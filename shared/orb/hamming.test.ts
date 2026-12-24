import { descriptorWords, hammingDistance32 } from "./hamming";
import { mulberry32 } from "./homography";
import { makeRandomFeatures } from "./test-fixtures";

function naiveDistance(a: Uint8Array, b: Uint8Array): number {
  let distance = 0;
  for (let i = 0; i < 32; i++) {
    let x = a[i] ^ b[i];
    while (x) {
      distance += x & 1;
      x >>= 1;
    }
  }
  return distance;
}

describe("hammingDistance32", () => {
  it("agrees with a per-byte reference on 1000 random pairs", () => {
    const rand = mulberry32(42);
    const a = makeRandomFeatures(rand, 1000, 512);
    const b = makeRandomFeatures(rand, 1000, 512);
    const aWords = descriptorWords(a);
    const bWords = descriptorWords(b);

    for (let i = 0; i < 1000; i++) {
      const expected = naiveDistance(
        a.descriptors.subarray(i * 32, i * 32 + 32),
        b.descriptors.subarray(i * 32, i * 32 + 32),
      );

      expect(hammingDistance32(aWords, i * 8, bWords, i * 8)).toBe(expected);
    }
  });
});

describe("descriptorWords", () => {
  it("views aligned descriptors in place and copies unaligned ones", () => {
    const rand = mulberry32(3);
    const aligned = makeRandomFeatures(rand, 5, 512);
    const backing = new Uint8Array(1 + aligned.descriptors.length);
    backing.set(aligned.descriptors, 1);
    const unaligned = { ...aligned, descriptors: backing.subarray(1) };

    const alignedWords = descriptorWords(aligned);
    const unalignedWords = descriptorWords(unaligned);

    expect(alignedWords.buffer).toBe(aligned.descriptors.buffer);
    expect(unalignedWords.buffer).not.toBe(backing.buffer);
    expect(Array.from(unalignedWords)).toEqual(Array.from(alignedWords));
  });
});
