import type { ImageRef } from "expo-image-manipulator";

import { loadLocalImage } from "@/lib/files/local-image";
import { reportError } from "@/lib/observability";
import { TimeoutError, withTimeout } from "@/lib/with-timeout";

export const PRESENTATION_LOAD_TIMEOUT_MS = 1500;

export class PresentationImages {
  private released = false;
  private images = new Set<ImageRef>();

  async load(uri: string): Promise<ImageRef | undefined> {
    if (this.released) return;
    let expired = false;
    const loading = loadLocalImage(uri, 2048).then((image) => {
      if (this.released || expired) {
        image.release();
        return;
      }
      this.images.add(image);
      return image;
    });
    try {
      return await withTimeout(loading, PRESENTATION_LOAD_TIMEOUT_MS, "Presentation image timed out");
    } catch (error) {
      if (error instanceof TimeoutError) expired = true;
      else if (!this.released) reportError(error, "capture.load_presentation", { level: "warning" });
    }
  }

  release() {
    this.released = true;
    this.images.forEach((image) => image.release());
    this.images.clear();
  }
}
