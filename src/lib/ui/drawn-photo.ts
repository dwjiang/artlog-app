import type { PixelSize } from "@/lib/files/image-header";

/**
 * expo-image props that decode a photo at the size it is drawn instead of the file's, for a slot that keeps its size:
 * every resize decodes the file again.
 *
 * expo-image fits the decoded picture inside its view, by the sides the file stores. That is too small for a photo that
 * fills its slot, and for one the camera stored sideways. A square as long as the drawn photo's long side is right for
 * both.
 */
export function drawnPhotoProps(photo: PixelSize, slot: PixelSize, contentFit: "cover" | "contain") {
  const ratios = [slot.width / photo.width, slot.height / photo.height];
  const scale = contentFit === "cover" ? Math.max(...ratios) : Math.min(...ratios);
  const side = scale * Math.max(photo.width, photo.height);
  return {
    enforceEarlyResizing: true,
    contentFit: "contain",
    style: {
      position: "absolute",
      width: side,
      height: side,
      left: (slot.width - side) / 2,
      top: (slot.height - side) / 2,
    },
  } as const;
}
