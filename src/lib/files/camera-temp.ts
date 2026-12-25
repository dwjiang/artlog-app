import { Directory, File, Paths } from "expo-file-system";

import { reportError } from "@/lib/observability";

import { removeFileIfExists } from "./remove-file";

export function removeCameraTempFile(uri: string): void {
  try {
    removeFileIfExists(uri);
  } catch (error) {
    reportError(error, "capture.cleanup_temporary_photo", { level: "warning" });
  }
}

/** The vision-rect module writes every crop here; storing a scan moves its crop into Documents. */
export function cropCacheDirectory(): Directory {
  return new Directory(Paths.cache, "crops");
}

export function cleanupCameraTempFiles(now = Date.now()): void {
  // VisionCamera writes its stills in the iOS container's tmp directory.
  removeOldPhotos(new Directory(Paths.document.parentDirectory, "tmp"), now);
  removeOldPhotos(cropCacheDirectory(), now);
}

/** Only UUID-named images, which is how VisionCamera and the vision-rect module name theirs. */
function removeOldPhotos(directory: Directory, now: number): void {
  try {
    if (!directory.exists) return;
    const cutoff = now - 24 * 60 * 60 * 1000;
    for (const file of directory.list()) {
      if (!(file instanceof File) || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.(?:jpe?g|heic)$/i.test(file.name)) {
        continue;
      }
      const modified = file.modificationTime;
      if (modified !== null && modified < cutoff) removeCameraTempFile(file.uri);
    }
  } catch (error) {
    reportError(error, "capture.cleanup_old_photos", { level: "warning" });
  }
}
