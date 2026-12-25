import { PixelRatio } from "react-native";

import type { PixelSize } from "@/lib/files/image-header";

/**
 * expo-image props that decode a photo at the size it is drawn instead of the file's, for a slot that keeps its size:
 * every resize decodes the file again.
 *
 * expo-image fits the decoded picture inside its view, by the sides the file stores. That is too small for a photo that
 * fills its slot, and for one the camera stored sideways. A square as long as the drawn photo's long side is right for
 * both.
 *
 * The photo is only sharp when its pixels land on the screen's, so it starts on a whole pixel and the square is a whole
 * number of them long.
 */
export function drawnPhotoProps(photo: PixelSize, slot: PixelSize, contentFit: "cover" | "contain") {
  const scale = PixelRatio.get();
  // The slot is laid out on whole pixels too: a photo that fills it reaches the next one, and one inside it stays short.
  const [whole, fit, step] = contentFit === "cover" ? [Math.ceil, Math.max, 1] : [Math.floor, Math.min, -1];
  const width = whole(slot.width * scale);
  const height = whole(slot.height * scale);
  const long = Math.max(photo.width, photo.height);
  let side = whole(fit((width * long) / photo.width, (height * long) / photo.height));
  // React Native keeps points in 32 bits. A size that rounds down there is decoded a pixel short, then stretched.
  while (Math.fround(side / scale) * scale < side) side += step;
  const start = (room: number, length: number) => Math.round((room - (length * side) / long) / 2) / scale;
  return {
    enforceEarlyResizing: true,
    // With "memory-disk", a larger view of the same photo can be handed this small decode (expo/expo#54408).
    cachePolicy: "memory",
    contentFit: "contain",
    contentPosition: "top left",
    style: {
      position: "absolute",
      width: side / scale,
      height: side / scale,
      left: start(width, photo.width),
      top: start(height, photo.height),
    },
  } as const;
}
