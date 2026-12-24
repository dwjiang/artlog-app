import { bitCounts16, descriptorWords } from "./hamming";
import { mulberry32 } from "./homography";
import { makeRandomFeatures } from "./test-fixtures";

describe("bitCounts16", () => {
  it("counts the set bits of every 16-bit value", () => {
    const expected = Array.from({ length: 0x10000 }, (_, v) => v.toString(2).replaceAll("0", "").length);

    expect(Array.from(bitCounts16())).toEqual(expected);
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
