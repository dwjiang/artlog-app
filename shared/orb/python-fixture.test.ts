// Cross-language guard for the ORB wire format: the bytes in
// shared/orb/fixtures/orb-features-v1.json were produced by scripts/data/pipeline/orb.py.

import { base64ToBytes } from "../../convex/lib/base64";
import model from "../model/model-version.json";
import { decodeOrbFeatures } from "./features";
import fixture from "./fixtures/orb-features-v1.json";

it("decodes the features the Python extractor wrote for the current model input", () => {
  const { count } = decodeOrbFeatures(
    base64ToBytes(fixture.descriptorsBase64).buffer,
    base64ToBytes(fixture.keypointsBase64).buffer,
  );

  expect(count).toBe(fixture.count);
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThanOrEqual(model.orbMaxKeypoints);
  expect(fixture.inputSize).toBe(model.inputSize);
});
