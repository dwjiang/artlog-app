// Cross-language guard for the ORB wire format: the bytes in
// shared/orb/fixtures/orb-features-v1.json were produced by scripts/data/pipeline/orb.py.

import model from "../model/model-version.json";
import fixture from "./fixtures/orb-features-v1.json";

const DESCRIPTOR_BYTES = 32;
const KEYPOINT_FLOATS = 4;
const MAX_KEYPOINTS = 1000;

function decodeBase64(text: string): ArrayBuffer {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

describe("ORB fixture written by the Python extractor", () => {
  const descriptors = decodeBase64(fixture.descriptorsBase64);
  const keypoints = decodeBase64(fixture.keypointsBase64);

  it("has count×32 descriptor bytes and count×16 keypoint bytes within the cap", () => {
    expect(fixture.count).toBeGreaterThan(0);
    expect(fixture.count).toBeLessThanOrEqual(Math.min(MAX_KEYPOINTS, model.orbMaxKeypoints));
    expect(descriptors.byteLength).toBe(fixture.count * DESCRIPTOR_BYTES);
    expect(keypoints.byteLength).toBe(fixture.count * KEYPOINT_FLOATS * 4);
    expect(fixture.inputSize).toBe(model.inputSize);
  });
});
