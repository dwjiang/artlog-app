import { drawnPhotoProps } from "./drawn-photo";

const slot = { width: 36, height: 44 };

it.each([
  ["cover", "portrait", { width: 1920, height: 2560 }],
  ["cover", "landscape", { width: 2560, height: 1920 }],
  ["cover", "panorama", { width: 5000, height: 1250 }],
  ["contain", "landscape", { width: 2560, height: 1920 }],
] as const)("draws a %s %s photo centred at the size its slot asks for", (fit, _, photo) => {
  const { style, contentFit, enforceEarlyResizing } = drawnPhotoProps(photo, slot, fit);
  expect({ contentFit, enforceEarlyResizing }).toEqual({ contentFit: "contain", enforceEarlyResizing: true });
  // Contained in a square, a photo reaches the square's sides with its long side whichever way it is stored.
  expect(style.width).toBe(style.height);
  const scale = style.width / Math.max(photo.width, photo.height);
  const filled = [(photo.width * scale) / slot.width, (photo.height * scale) / slot.height];
  expect(fit === "cover" ? Math.min(...filled) : Math.max(...filled)).toBeCloseTo(1);
  expect(style.left + style.width / 2).toBeCloseTo(slot.width / 2);
  expect(style.top + style.height / 2).toBeCloseTo(slot.height / 2);
});
