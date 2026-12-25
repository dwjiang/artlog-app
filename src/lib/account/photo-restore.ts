import { Paths } from "expo-file-system";

import {
  type DownloadedPicture,
  listMissingAlbumPhotos,
  listMissingCrops,
  storeMissingAlbumPhotos,
  storeMissingCrops,
} from "@/db/repos/missing-pictures";
import { isTransientError } from "@/lib/network-error";
import { whenIdle } from "@/lib/when-idle";

import { clearCropDownloadFailure, recordCropDownloadFailure } from "./crop-download-failures";
import { subscribeOwnerSwitch } from "./owner-store";
import { downloadCollectionPhoto, removePhotoFile } from "./photo-transfer";
import { reportTransferFailure } from "./photo-transfer-failures";
import type { SyncContext } from "./sync";

// Each round fills about a screen of the collection. Its pictures land in one database write, because every write makes
// the open screens read the whole collection again.
const ROUND = 20;
// Enough to hide most of each small crop's round trip. All phones' downloads share the server's request slots.
const PARALLEL_DOWNLOADS = 4;
const MIN_FREE_BYTES = 10 * 1024 ** 2;
// This many failures in a row look like the server's fault, so asking for the rest would only add to its trouble. Fewer
// would also stop at a server that still sends some of them, and the wait after a stop costs more than their requests.
const FAILURES_IN_A_ROW = 20;

// Files the server failed to send in an earlier run. Failing again says nothing new about the server, so a few broken
// ones cannot end every run before the rest arrive.
const failedBefore = new Set<string>();
subscribeOwnerSwitch(() => failedBefore.clear());

const isGone = (error: unknown): boolean => error instanceof Error && error.message.endsWith("response has status 404");

/**
 * Downloads the pictures this phone has never stored: the small crops every list shows, then the full photos. Each round
 * looks again, so crops that arrive during a restore go ahead of the photos still missing.
 */
export async function restorePhotos(
  context: SyncContext,
  token: string,
  isCurrent: () => boolean,
  onStored: () => void,
): Promise<void> {
  // Left out of later rounds, so one broken picture cannot hold up the rest. The next run tries it again.
  const failed = { crop: new Set<string>(), photo: new Set<string>() };
  let failure: unknown;
  let failuresInARow = 0;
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
          failedBefore.delete(storageId);
          failuresInARow = 0;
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
          if (isGone(error) || failedBefore.has(storageId)) continue;
          failedBefore.add(storageId);
          if (++failuresInARow >= FAILURES_IN_A_ROW) stopped = true;
        }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL_DOWNLOADS }, worker));
    // As in the journal sync: let the open screens catch up with the last write first.
    await whenIdle();

    const store = kind === "crop" ? storeMissingCrops : storeMissingAlbumPhotos;
    let unwanted = downloaded;
    try {
      if (isCurrent()) unwanted = store(downloaded, context.owner);
    } finally {
      for (const { path } of unwanted) removePhotoFile(path);
    }
    if (unwanted.length < downloaded.length) onStored();
    if (kind === "crop") for (const { storageId } of downloaded) clearCropDownloadFailure(storageId);
    if (stopped) break;
  }
  if (failure) throw failure;
}
