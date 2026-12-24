import { and, desc, eq, isNotNull, isNull, notInArray, sql } from "drizzle-orm";

import { db } from "@/db/client";
import { artworkPhotos, savedWorks } from "@/db/schema";

import { serverAccepted } from "./server-accepted";

/** A picture the server holds and this phone has never stored. For a crop, both IDs are its artwork's. */
export type MissingPicture = { localId: string; savedLocalId: string; storageId: string };
export type DownloadedPicture = MissingPicture & { path: string };

/** Newest first. */
export function listMissingCrops(owner: string, skipLocalIds: Iterable<string>, limit: number): MissingPicture[] {
  return db
    .select({
      localId: savedWorks.localId,
      savedLocalId: savedWorks.localId,
      storageId: sql<string>`${savedWorks.cropStorageId}`,
    })
    .from(savedWorks)
    .where(
      and(
        eq(savedWorks.owner, owner),
        isNull(savedWorks.deletedAt),
        serverAccepted(savedWorks),
        isNull(savedWorks.cropPath),
        isNotNull(savedWorks.cropStorageId),
        notInArray(savedWorks.localId, [...skipLocalIds]),
      ),
    )
    .orderBy(desc(savedWorks.savedAt))
    .limit(limit)
    .all();
}

/** Newest first. */
export function listMissingAlbumPhotos(owner: string, skipLocalIds: Iterable<string>, limit: number): MissingPicture[] {
  return db
    .select({
      localId: artworkPhotos.localId,
      savedLocalId: artworkPhotos.savedLocalId,
      storageId: sql<string>`${artworkPhotos.storageId}`,
    })
    .from(artworkPhotos)
    .innerJoin(
      savedWorks,
      and(eq(savedWorks.owner, artworkPhotos.owner), eq(savedWorks.localId, artworkPhotos.savedLocalId)),
    )
    .where(
      and(
        eq(artworkPhotos.owner, owner),
        isNull(savedWorks.deletedAt),
        serverAccepted(savedWorks),
        isNull(artworkPhotos.deletedAt),
        isNotNull(artworkPhotos.syncedAt),
        isNull(artworkPhotos.path),
        isNotNull(artworkPhotos.storageId),
        notInArray(artworkPhotos.localId, [...skipLocalIds]),
      ),
    )
    .orderBy(desc(artworkPhotos.capturedAt))
    .limit(limit)
    .all();
}

/** Records crops in one write and returns those whose artwork was deleted or given another crop meanwhile. */
export function storeMissingCrops(crops: DownloadedPicture[], owner: string): DownloadedPicture[] {
  return db.transaction((tx) =>
    crops.filter(
      ({ localId, storageId, path }) =>
        tx
          .update(savedWorks)
          .set({ cropPath: path })
          .where(
            and(
              eq(savedWorks.owner, owner),
              eq(savedWorks.localId, localId),
              isNull(savedWorks.deletedAt),
              isNull(savedWorks.cropPath),
              eq(savedWorks.cropStorageId, storageId),
            ),
          )
          .returning({ localId: savedWorks.localId })
          .all().length === 0,
    ),
  );
}

/** Records album photos in one write and returns those deleted meanwhile. */
export function storeMissingAlbumPhotos(photos: DownloadedPicture[], owner: string): DownloadedPicture[] {
  return db.transaction((tx) =>
    photos.filter(
      ({ localId, storageId, path }) =>
        tx
          .update(artworkPhotos)
          .set({ path })
          .where(
            and(
              eq(artworkPhotos.owner, owner),
              eq(artworkPhotos.localId, localId),
              isNull(artworkPhotos.deletedAt),
              isNull(artworkPhotos.path),
              eq(artworkPhotos.storageId, storageId),
            ),
          )
          .returning({ localId: artworkPhotos.localId })
          .all().length === 0,
    ),
  );
}
