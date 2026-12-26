import { SaveFormat, type ImageResult } from "expo-image-manipulator";

import { loadLocalImage } from "@/lib/files/local-image";
import { removeFileIfExists } from "@/lib/files/remove-file";
import { reportError } from "@/lib/observability";

/** The contribution crop becomes the next visitor's thumbnail; contributions.ts caps it at 200 KB. */
export const CONTRIBUTION_CROP_SIZE = 256;
export const CONTRIBUTION_CROP_QUALITY = 0.85;

export function removeFile(uri: string): void {
  try {
    removeFileIfExists(uri);
  } catch (error) {
    reportError(error, "label.remove_temporary_image", { level: "warning" });
    console.warn("Could not remove a temporary image", error);
  }
}

/** The contribution crop for upload: the letterboxed square at 256 px, JPEG 0.85, written to the cache; the caller removes it. */
export async function resizeCropForContribution(cropUri: string): Promise<ImageResult> {
  const image = await loadLocalImage(cropUri, CONTRIBUTION_CROP_SIZE);
  try {
    return await image.saveAsync({
      format: SaveFormat.JPEG,
      compress: CONTRIBUTION_CROP_QUALITY,
    });
  } finally {
    image.release();
  }
}
