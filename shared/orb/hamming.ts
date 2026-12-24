import type { OrbFeatures } from "./features";

export const DESCRIPTOR_WORDS = 8;

let bitCounts: Uint8Array | undefined;

// Set bits of every 16-bit value. Built on first use, so importing this module costs nothing.
export function bitCounts16(): Uint8Array {
  if (!bitCounts) {
    bitCounts = new Uint8Array(0x10000);
    for (let v = 1; v < bitCounts.length; v++) bitCounts[v] = bitCounts[v >> 1] + (v & 1);
  }
  return bitCounts;
}

export function descriptorWords(features: OrbFeatures): Uint32Array {
  const bytes = features.descriptors;
  if (bytes.byteOffset % Uint32Array.BYTES_PER_ELEMENT === 0) {
    return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / Uint32Array.BYTES_PER_ELEMENT);
  }
  return new Uint32Array(bytes.slice().buffer);
}
