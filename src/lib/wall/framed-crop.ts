import { useState } from "react";

import type { ArtworkPhoto, SavedWork } from "@/db/schema";

// A failed crop falls back to its original. An original can fail independently and leave a usable crop.
export function useFramedPhotos() {
  const [failedPhotos, setFailedPhotos] = useState<Record<string, boolean>>({});
  const markFailed = (path: string) => setFailedPhotos((previous) => ({ ...previous, [path]: true }));
  function cropOf(
    work: Pick<SavedWork, "cropPath" | "cropPhotoLocalId">,
    photo: Pick<ArtworkPhoto, "localId" | "kind">,
  ) {
    const { cropPath, cropPhotoLocalId } = work;
    if (photo.kind === "full" && photo.localId === cropPhotoLocalId && cropPath && !failedPhotos[cropPath]) {
      return cropPath;
    }
  }
  return { cropOf, failedPhotos, markFailed };
}
