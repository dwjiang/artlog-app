import type * as repository from "@/db/repos/saved-works";
import type { SavedWork } from "@/db/schema";
import { failureDetails } from "@/lib/failure-step";
import { isTransientError } from "@/lib/network-error";
import type { CollectionPhotoKind } from "@/shared/collection/photo-limits";

import { clearCropDownloadFailure, recordCropDownloadFailure } from "./crop-download-failures";
import type { PhotoUpload } from "./photo-transfer";
import { reportTransferFailure } from "./photo-transfer-failures";

export type PhotoSyncDependencies = Pick<
  typeof repository,
  | "listPhotoTransfers"
  | "getSavedWork"
  | "updatePhotoTransfer"
  | "listDeletedPhotoFiles"
  | "isPhotoFileReferenced"
  | "clearDeletedPhotoPaths"
> & {
  upload: (localId: string, kind: CollectionPhotoKind, path: string) => Promise<PhotoUpload>;
  download: (localId: string, kind: CollectionPhotoKind, storageId: string) => Promise<string>;
  removeFile: (path: string) => void;
  onUnreadableCrop?: (path: string) => void;
};

/** The server crop the account holds but this phone has not downloaded yet; `restorePhotos` fills cropPath. */
export const cropSyncing = (work: Pick<SavedWork, "cropPath" | "cropStorageId">): string | null =>
  (!work.cropPath && work.cropStorageId) || null;

export async function syncCollectionPhotos(deps: PhotoSyncDependencies, isCurrent = () => true): Promise<void> {
  while (isCurrent()) {
    const deleted = await deps.listDeletedPhotoFiles();
    if (deleted.length === 0) break;
    for (const work of deleted) {
      for (const path of new Set([work.photoPath, work.cropPath])) {
        if (!isCurrent()) return;
        if (path && !(await deps.isPhotoFileReferenced(path))) {
          deps.removeFile(path);
        }
      }
      await deps.clearDeletedPhotoPaths(work.localId);
    }
  }
  let failure: unknown;
  let afterLocalId: string | undefined;
  while (isCurrent()) {
    const pending = await deps.listPhotoTransfers(undefined, afterLocalId);
    if (pending.length === 0) {
      if (failure) throw failure;
      if (afterLocalId === undefined) return;
      // A crop edited during upload stays pending; drain it after finishing this sweep.
      afterLocalId = undefined;
      continue;
    }
    // Only the crop travels with the save; the full photo is an album row and transfers with the album.
    for (const work of pending) {
      if (!isCurrent()) return;
      const current = await deps.getSavedWork(work.localId);
      if (!isCurrent()) return;
      if (!current || current.deletedAt !== null) continue;
      try {
        if (current.cropPath && !current.cropStorageId) {
          const uploaded = await deps.upload(work.localId, "crop", current.cropPath);
          if (!isCurrent()) return;
          await deps.updatePhotoTransfer(
            work.localId,
            {
              cropStorageId: uploaded.storageId,
              photoUpdatedAt: uploaded.photoUpdatedAt,
            },
            undefined,
            current,
          );
        } else if (current.cropPath && current.cropStorageId) {
          const downloaded = await deps.download(work.localId, "crop", current.cropStorageId);
          clearCropDownloadFailure(current.cropStorageId);
          if (
            !isCurrent()
            || !(await deps.updatePhotoTransfer(work.localId, { cropPath: downloaded }, undefined, current))
          ) {
            deps.removeFile(downloaded);
          }
        }
      } catch (error) {
        if (isTransientError(error)) throw error;
        reportTransferFailure(error, "crop", current.cropStorageId ? "download" : "upload");
        if (!isCurrent()) return;
        const details = failureDetails(error);
        if (current.cropStorageId) {
          recordCropDownloadFailure(current.cropStorageId);
        } else if (current.cropPath && details?.step === "read_source" && details.source_exists) {
          deps.onUnreadableCrop?.(current.cropPath);
        }
        failure = error;
      }
    }
    afterLocalId = pending.at(-1)!.localId;
  }
}
