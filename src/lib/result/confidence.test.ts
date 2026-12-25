import { formatConfidence } from "./confidence";

it.each([
  [0, "1% confidence"],
  [0.005, "1% confidence"],
  [0.31, "31% confidence"],
  [0.626, "63% confidence"],
  [1, "100% confidence"],
])("formats candidate probability %s as %s", (probability, label) => {
  expect(formatConfidence(probability)).toBe(label);
});

it("omits an unavailable confidence", () => {
  expect(formatConfidence(undefined)).toBeUndefined();
});
