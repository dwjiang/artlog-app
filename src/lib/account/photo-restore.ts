import { Paths } from "expo-file-system";

import {
  type DownloadedPicture,
  listMissingAlbumPhotos,
  listMissingCrops,
  storeMissingAlbumPhotos,
  storeMissingCrops,
} from "@/db/repos/missing-pictures";
import { isTransientError } from "@/lib/network-error";

import { clearCropDownloadFailure, recordCropDownloadFailure } from "./crop-download-failures";
import { downloadCollectionPhoto, removePhotoFile } from "./photo-transfer";
import { reportTransferFailure } from "./photo-transfer-failures";
import type { SyncContext } from "./sync";

// Each round fills about a screen of the collection. Its pictures land in one database write, because every write makes
// the open screens read the whole collection again.
const ROUND = 20;
// Enough to hide most of each small crop's round trip. All phones' downloads share the server's request slots.
const PARALLEL_DOWNLOADS = 4;
const MIN_FREE_BYTES = 10 * 1024 ** 2;

/**
 * Downloads the pictures this phone has never stored: the small crops every list shows, then the full photos. Each round
 * looks again, so crops that arrive during a restore go ahead of the photos still missing.
 */
export async function restorePhotos(context: SyncContext, token: string, isCurrent: () => boolean): Promise<void> {
  // Left out of later rounds, so one broken picture cannot hold up the rest. The next run tries it again.
  const failed = { crop: new Set<string>(), photo: new Set<string>() };
  let failure: unknown;
  let stopped = false;
  while (isCurrent()) {
    const crops = listMissingCrops(context.owner, failed.crop, ROUND);
    const kind = crops.length > 0 ? "crop" : "photo";
    const missing = crops.length > 0 ? crops : listMissingAlbumPhotos(context.owner, failed.photo, ROUND);
    if (missing.length === 0) break;

    const downloaded: DownloadedPicture[] = [];
    const worker = async (): Promise<void> => {
      while (!stopped && isCurrent()) {
        const picture = missing.shift();
        if (!picture) return;
        const { localId, savedLocalId, storageId } = picture;
        try {
          const photoId = kind === "photo" ? localId : undefined;
          const path = await downloadCollectionPhoto(token, context.scope, savedLocalId, kind, storageId, photoId);
          downloaded.push({ ...picture, path });
        } catch (error) {
          if (!isCurrent()) return;
          failure = error;
          if (isTransientError(error)) {
            stopped = true;
            return;
          }
          failed[kind].add(localId);
          reportTransferFailure(error, kind === "crop" ? "crop" : "album", "download");
          if (kind === "crop") recordCropDownloadFailure(storageId);
          // On a full phone, every remaining picture would download only to fail to save.
          if (Paths.availableDiskSpace < MIN_FREE_BYTES) stopped = true;
        }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL_DOWNLOADS }, worker));

    const store = kind === "crop" ? storeMissingCrops : storeMissingAlbumPhotos;
    const unwanted = isCurrent() ? store(downloaded, context.owner) : downloaded;
    for (const { path } of unwanted) removePhotoFile(path);
    if (kind === "crop") for (const { storageId } of downloaded) clearCropDownloadFailure(storageId);
    if (stopped) break;
  }
  if (failure) throw failure;
}
