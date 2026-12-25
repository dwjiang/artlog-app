import type { ConvexError } from "convex/values";

import {
  acknowledgeAlbum,
  albumPhotoTransfers,
  applyAlbum,
  clearDeletedAlbumPhotoPath,
  deletedAlbumPhotoFiles,
  encounterInput,
  pendingAlbum,
  photoInput,
  updateAlbumTransfer,
} from "@/db/repos/artwork-album";
import { hasLegacyAlbumRecovery, recoverLegacyAlbumPhotos } from "@/db/repos/legacy-album-recovery";
import { getSavedWork, isPhotoFileReferenced, upsertFromRemote } from "@/db/repos/saved-works";
import { getSetting, setSetting } from "@/db/repos/settings";
import { upsertVisitsFromRemote } from "@/db/repos/visits";
import { convex } from "@/lib/convex-client";
import { restorePhotoForUpload } from "@/lib/files/photo-original";
import { photoSourceExists } from "@/lib/files/photo-transfer-needed";
import { scanPreviewPath } from "@/lib/files/photos";
import { removeUnreferencedPhotos } from "@/lib/files/unreferenced-photos";
import { convexErrorCode, isTransientError } from "@/lib/network-error";
import { whenIdle } from "@/lib/when-idle";
import type { RefusedAlbumRows } from "@/shared/collection/album";

import { api } from "../../../convex/_generated/api";
import { downloadCollectionPhoto, removePhotoFile, uploadCollectionPhoto } from "./photo-transfer";
import { reportTransferFailure } from "./photo-transfer-failures";
import type { SyncContext } from "./sync";

function refusedRows(error: unknown): RefusedAlbumRows | undefined {
  if (convexErrorCode(error) !== "album_full") return;
  const { photos, encounters } = (error as ConvexError<Partial<RefusedAlbumRows>>).data;
  return photos && encounters ? { photos, encounters } : undefined;
}

export async function syncArtworkAlbums(
  context: SyncContext,
  token: string,
  isCurrent: () => boolean,
  onRows?: () => void,
) {
  while (isCurrent()) {
    const deleted = deletedAlbumPhotoFiles(context.owner);
    if (deleted.length === 0) break;
    for (const photo of deleted) {
      const paths = new Set([
        photo.path,
        photo.capture?.photoPath,
        photo.capture?.cropPath,
        photo.capture && scanPreviewPath(photo.capture.cropPath),
        photo.capture?.labelPhotoPath,
      ]);
      for (const path of paths) {
        if (!isCurrent()) return;
        if (path && !(await isPhotoFileReferenced(path))) {
          removePhotoFile(path);
        }
      }
      clearDeletedAlbumPhotoPath(photo.localId, context.owner, photo.capture);
    }
  }
  const key = `albumSync:${context.owner}`;
  let since = Number((await getSetting(key)) ?? 0);
  let recovering = hasLegacyAlbumRecovery(context.owner);
  // Failed rows and photos stay pending, so advance past them before reporting the sweep's failure.
  let failure: unknown;
  const refused: RefusedAlbumRows = { photos: [], encounters: [] };
  for (let page = 0; isCurrent(); page++) {
    const pending = recovering ? { photos: [], encounters: [] } : pendingAlbum(context.owner, refused);
    let result;
    try {
      result = await convex.mutation(api.artworkAlbums.sync, {
        scope: context.scope,
        since,
        photos: pending.photos.map(photoInput),
        encounters: pending.encounters.map(encounterInput),
      });
    } catch (error) {
      const full = refusedRows(error);
      if (!full) throw error;
      refused.photos.push(...full.photos);
      refused.encounters.push(...full.encounters);
      failure = error;
      continue;
    }
    // As in the journal sync: let the open screens catch up with the last page first.
    if (page > 0) await whenIdle();
    if (!isCurrent()) return;
    await upsertVisitsFromRemote(result.visits, context.owner);
    if (!isCurrent()) return;
    await removeUnreferencedPhotos(await upsertFromRemote(result.saves, context.owner));
    if (!isCurrent()) return;
    acknowledgeAlbum(pending, context.owner);
    applyAlbum(result.photos, result.encounters, context.owner);
    since = result.checkpoint;
    await setSetting(key, String(since));
    if (!isCurrent()) return;
    if (result.photos.length > 0 || result.encounters.length > 0) onRows?.();
    if (recovering && !result.hasMore) {
      recoverLegacyAlbumPhotos(context.owner);
      recovering = false;
    }
    const left = pendingAlbum(context.owner, refused);
    if (!result.hasMore && left.photos.length === 0 && left.encounters.length === 0) {
      break;
    }
  }
  let afterLocalId: string | undefined;
  while (isCurrent()) {
    const photos = albumPhotoTransfers(context.owner, afterLocalId);
    if (photos.length === 0) {
      if (failure) throw failure;
      if (afterLocalId === undefined) return;
      // A recovered legacy download still needs an album upload before its backup is ready to publish.
      afterLocalId = undefined;
      continue;
    }
    for (const photo of photos) {
      if (!isCurrent()) return;
      const upload = !photo.storageId && photoSourceExists(photo.path, "album");
      try {
        if (upload && photo.path) {
          await restorePhotoForUpload(photo.path);
          if (!isCurrent()) return;
          const { storageId } = await uploadCollectionPhoto(
            token,
            context.scope,
            photo.savedLocalId,
            "photo",
            photo.path,
            isCurrent,
            photo.localId,
          );
          if (isCurrent()) {
            updateAlbumTransfer(photo.localId, { storageId }, context.owner);
          }
        } else if (photo.storageId || photo.recoveryStorageId) {
          const storageId = photo.storageId ?? photo.recoveryStorageId!;
          const work = !photo.storageId ? await getSavedWork(photo.savedLocalId, context.owner) : undefined;
          if (!isCurrent()) return;
          if (!photo.storageId && work?.cropStorageId !== storageId) continue;
          // A legacy album may have been recovered from the save's crop. Read it through that owned source, into a file
          // named after the photo: the save's own crop may be downloading at the same time.
          const kind = photo.storageId ? "photo" : "crop";
          const path = await downloadCollectionPhoto(
            token,
            context.scope,
            photo.savedLocalId,
            kind,
            storageId,
            photo.localId,
          );
          if (!isCurrent() || !updateAlbumTransfer(photo.localId, { path }, context.owner)) {
            removePhotoFile(path);
          }
        }
      } catch (error) {
        if (isTransientError(error)) throw error;
        reportTransferFailure(error, "album", upload ? "upload" : "download");
        failure ??= error;
      }
    }
    afterLocalId = photos.at(-1)!.localId;
  }
}
