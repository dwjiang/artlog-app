import { PixelRatio } from "react-native";

import { drawnPhotoProps } from "./drawn-photo";

const portrait = { width: 1920, height: 2560 };
const landscape = { width: 2560, height: 1920 };
const panorama = { width: 5000, height: 1250 };

/** Where a photo starts and ends along its slot, in screen pixels. It is drawn from the top left of a square view. */
function drawn(photo: typeof portrait, slot: typeof portrait, contentFit: "cover" | "contain", scale: number) {
  jest.spyOn(PixelRatio, "get").mockReturnValue(scale);
  const { style } = drawnPhotoProps(photo, slot, contentFit);
  const size = (axis: "width" | "height") => (style[axis] * photo[axis]) / Math.max(photo.width, photo.height);
  return {
    // React Native keeps points in 32 bits, and the decoder drops what is left of a pixel.
    decoded: Math.floor(Math.fround(style.width) * scale),
    square: style.width * scale,
    axes: [
      { start: style.left * scale, end: (style.left + size("width")) * scale, slot: slot.width * scale },
      { start: style.top * scale, end: (style.top + size("height")) * scale, slot: slot.height * scale },
    ],
  };
}

afterEach(() => jest.restoreAllMocks());

it("keeps the small decode where a larger view of the same photo is not handed it", () => {
  expect(drawnPhotoProps(portrait, { width: 58, height: 58 }, "cover").cachePolicy).toBe("memory");
});

// The visit tile on 402, 393, 375 and 390 point phones, and the strip in Add Photos.
it.each([
  [3, portrait, { width: 179, height: 179 / 1.04 }],
  [3, landscape, { width: 179, height: 179 / 1.04 }],
  [3, portrait, { width: 174.5, height: 174.5 / 1.04 }],
  [2, landscape, { width: 165.5, height: 165.5 / 1.04 }],
  [2, panorama, { width: 58, height: 58 }],
  [3, landscape, { width: 173, height: 173 / 1.04 }],
])("fills a slot from a whole pixel, centred, at %sx", (scale, photo, slot) => {
  const { decoded, square, axes } = drawn(photo, slot, "cover", scale);
  expect(decoded).toBeCloseTo(square);
  for (const { start, end, slot: length } of axes) {
    expect(start).toBeCloseTo(Math.round(start));
    expect(start).toBeLessThan(0.01);
    expect(end).toBeGreaterThan(length - 0.01);
    expect(Math.abs(start + end - length)).toBeLessThan(2);
  }
});

it.each([
  [3, portrait, { width: 370, height: 200 }],
  [3, landscape, { width: 100, height: 62.5 }],
])("fits inside a slot from a whole pixel, centred, at %sx", (scale, photo, slot) => {
  const { decoded, square, axes } = drawn(photo, slot, "contain", scale);
  expect(decoded).toBeCloseTo(square);
  for (const { start, end, slot: length } of axes) {
    expect(start).toBeCloseTo(Math.round(start));
    expect(start).toBeGreaterThan(-0.01);
    expect(end).toBeLessThan(length + 0.01);
    expect(Math.abs(start + end - length)).toBeLessThan(2);
  }
  expect(Math.min(...axes.map(({ start, end, slot: length }) => length - (end - start)))).toBeLessThan(scale);
});
