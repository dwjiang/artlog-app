import type { PreparedPainting } from "@/lib/capture/stages";

/** A crop of a landscape painting in a portrait photo. */
export const painting: PreparedPainting = {
  cropUri: "file:///crop.jpg",
  corners: [
    [0.1, 0.2],
    [0.9, 0.2],
    [0.9, 0.8],
    [0.1, 0.8],
  ],
  photoSize: { width: 1200, height: 1600 },
  contentBounds: { x: 0, y: 64, width: 512, height: 384 },
  cropSize: 512,
};
