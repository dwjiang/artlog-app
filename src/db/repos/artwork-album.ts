import {
  and,
  asc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  not,
  notInArray,
  or,
  sql,
  type SQLWrapper,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import { db } from "@/db/client";
import {
  artworkEncounters,
  artworkPhotos,
  pendingScans,
  savedWorks,
  visits,
  type ArtworkPhoto,
  type NewSavedWork,
  type PendingScan,
} from "@/db/schema";
import { getLocalOwner } from "@/lib/account/owner-store";
import { requestCollectionSync } from "@/lib/account/sync-events";
import {
  nextPhotoTransfers,
  photoSourceExists,
  photoTransferNeeded,
  photoUnrecoverable,
} from "@/lib/files/photo-transfer-needed";
import { readStoredFiles } from "@/lib/files/stored-files";
import type { AlbumEncounter, AlbumPhoto, RefusedAlbumRows } from "@/shared/collection/album";

import type { Doc } from "../../../convex/_generated/dataModel";
import { hasLegacyAlbumRecovery } from "./legacy-album-recovery";
import { serverAccepted } from "./server-accepted";

function requireWork(localId: string, owner: string) {
  const work = db
    .select()
    .from(savedWorks)
    .where(and(eq(savedWorks.owner, owner), eq(savedWorks.localId, localId), isNull(savedWorks.deletedAt)))
    .get();
  if (!work) throw new Error("Artwork is unavailable");
  return work;
}
function requireVisit(localId: string, owner: string, { discarded = false } = {}) {
  const visit = db
    .select()
    .from(visits)
    .where(and(eq(visits.owner, owner), eq(visits.localId, localId)))
    .get();
  if (!visit || (!discarded && visit.deletedAt !== null)) {
    throw new Error("Visit is unavailable");
  }
  return visit;
}
export function selectArtworkPhotos(savedLocalId: string, owner = getLocalOwner()) {
  return db
    .select()
    .from(artworkPhotos)
    .where(
      and(
        eq(artworkPhotos.owner, owner),
        eq(artworkPhotos.savedLocalId, savedLocalId),
        isNull(artworkPhotos.deletedAt),
      ),
    )
    .orderBy(asc(artworkPhotos.capturedAt), asc(artworkPhotos.localId));
}
/** The photo an artwork is first hung with. Walls are public, so a wall label shows only once its owner picks it. */
export function firstWallPhotoId(savedLocalId: string, owner = getLocalOwner()) {
  return selectArtworkPhotos(savedLocalId, owner)
    .all()
    .find((photo) => photo.kind !== "label")?.localId;
}
/** Photos captured during one visit; a photo saved without a visit or at another visit belongs to neither share. */
export function selectVisitArtworkPhotos(savedLocalId: string, visitLocalId: string, owner = getLocalOwner()) {
  return db
    .select()
    .from(artworkPhotos)
    .where(
      and(
        eq(artworkPhotos.owner, owner),
        eq(artworkPhotos.savedLocalId, savedLocalId),
        eq(artworkPhotos.visitLocalId, visitLocalId),
        isNull(artworkPhotos.deletedAt),
      ),
    )
    .orderBy(asc(artworkPhotos.capturedAt), asc(artworkPhotos.localId));
}
/** Any album row with this id, tombstoned or live; ids are stable so a capture's row outlives its file path. */
export function findArtworkPhoto(localId: string, owner = getLocalOwner()) {
  return db
    .select()
    .from(artworkPhotos)
    .where(and(eq(artworkPhotos.owner, owner), eq(artworkPhotos.localId, localId)))
    .get();
}
export function findCapturePhoto(localId: string, owner = getLocalOwner()) {
  const capture = db
    .select({ savedPhotoLocalId: pendingScans.savedPhotoLocalId })
    .from(pendingScans)
    .where(and(eq(pendingScans.owner, owner), eq(pendingScans.localId, localId)))
    .get();
  return findArtworkPhoto(capture?.savedPhotoLocalId ?? localId, owner);
}
export function selectArtworkEncounters(owner = getLocalOwner()) {
  return db
    .select()
    .from(artworkEncounters)
    .where(and(eq(artworkEncounters.owner, owner), isNull(artworkEncounters.deletedAt)));
}
export function isArtworkInVisit(savedLocalId: string, owner = getLocalOwner()) {
  return !!db
    .select({ visitLocalId: artworkEncounters.visitLocalId })
    .from(artworkEncounters)
    .where(
      and(
        eq(artworkEncounters.owner, owner),
        eq(artworkEncounters.savedLocalId, savedLocalId),
        isNull(artworkEncounters.deletedAt),
      ),
    )
    .get();
}
export function linkArtworkVisit(savedLocalId: string, visitLocalId: string, owner = getLocalOwner()) {
  requireWork(savedLocalId, owner);
  requireVisit(visitLocalId, owner);
  const existing = db
    .select()
    .from(artworkEncounters)
    .where(
      and(
        eq(artworkEncounters.owner, owner),
        eq(artworkEncounters.savedLocalId, savedLocalId),
        eq(artworkEncounters.visitLocalId, visitLocalId),
      ),
    )
    .get();
  if (existing?.deletedAt === null) return;
  db.insert(artworkEncounters)
    .values({ owner, savedLocalId, visitLocalId })
    .onConflictDoUpdate({
      target: [artworkEncounters.owner, artworkEncounters.savedLocalId, artworkEncounters.visitLocalId],
      set: {
        deletedAt: null,
        syncedAt: null,
        revision: sql`${artworkEncounters.revision} + 1`,
      },
    })
    .run();
  requestCollectionSync();
}
export function linkArtworksVisit(savedLocalIds: string[], visitLocalId: string, owner = getLocalOwner()) {
  db.transaction(() => {
    for (const id of new Set(savedLocalIds)) {
      linkArtworkVisit(id, visitLocalId, owner);
    }
  });
}
/** Recovers a missed visit without moving photos that already belong to one. */
export function recoverArtworkVisits(
  encounters: { savedId: string; visitId: string; photoIds?: string[] }[],
  owner = getLocalOwner(),
) {
  db.transaction((tx) => {
    for (const { savedId, visitId, photoIds } of encounters) {
      linkArtworkVisit(savedId, visitId, owner);
      tx.update(artworkPhotos)
        .set({ visitLocalId: visitId, syncedAt: null, revision: sql`${artworkPhotos.revision} + 1` })
        .where(
          and(
            eq(artworkPhotos.owner, owner),
            eq(artworkPhotos.savedLocalId, savedId),
            isNull(artworkPhotos.visitLocalId),
            isNull(artworkPhotos.deletedAt),
            photoIds === undefined ? undefined : inArray(artworkPhotos.localId, photoIds),
          ),
        )
        .run();
    }
  });
  requestCollectionSync();
}
export function linkArtworkVisits(savedLocalId: string, visitLocalIds: string[], owner = getLocalOwner()) {
  db.transaction(() => {
    for (const id of new Set(visitLocalIds)) {
      linkArtworkVisit(savedLocalId, id, owner);
    }
  });
}
export function addArtworkPhoto(input: AlbumPhoto & { path: string }, owner = getLocalOwner()) {
  requireWork(input.savedLocalId, owner);
  if (input.visitLocalId) requireVisit(input.visitLocalId, owner);
  const existing = db
    .select()
    .from(artworkPhotos)
    .where(and(eq(artworkPhotos.owner, owner), eq(artworkPhotos.localId, input.localId)))
    .get();
  if (existing && existing.savedLocalId !== input.savedLocalId) {
    throw new Error("Photo already belongs to another artwork");
  }
  if (!existing && selectArtworkPhotos(input.savedLocalId, owner).all().length >= 100) {
    throw new Error("An artwork can hold 100 photos");
  }
  db.transaction(() => {
    db.insert(artworkPhotos)
      .values({ ...input, owner })
      .onConflictDoNothing()
      .run();
    if (input.visitLocalId) {
      linkArtworkVisit(input.savedLocalId, input.visitLocalId, owner);
    }
  });
  requestCollectionSync();
}
export function editArtworkPhoto(
  localId: string,
  patch: Pick<Partial<ArtworkPhoto>, "kind" | "caption" | "deletedAt" | "savedLocalId">,
  owner = getLocalOwner(),
) {
  const photo = db
    .select()
    .from(artworkPhotos)
    .where(and(eq(artworkPhotos.owner, owner), eq(artworkPhotos.localId, localId)))
    .get();
  if (!photo || photo.deletedAt !== null) {
    throw new Error("Photo is unavailable");
  }
  requireWork(photo.savedLocalId, owner);
  if (patch.savedLocalId) requireWork(patch.savedLocalId, owner);
  const moving = patch.savedLocalId && patch.savedLocalId !== photo.savedLocalId;
  if (moving && selectArtworkPhotos(patch.savedLocalId!, owner).all().length >= 100) {
    throw new Error("An artwork can hold 100 photos");
  }
  db.transaction(() => {
    if (
      moving
      && photo.visitLocalId
      && requireVisit(photo.visitLocalId, owner, { discarded: true }).deletedAt === null
    ) {
      linkArtworkVisit(patch.savedLocalId!, photo.visitLocalId, owner);
    }
    db.update(artworkPhotos)
      .set({
        ...patch,
        syncedAt: null,
        revision: sql`${artworkPhotos.revision} + 1`,
      })
      .where(and(eq(artworkPhotos.owner, owner), eq(artworkPhotos.localId, localId)))
      .run();
  });
  requestCollectionSync();
}
// applyAlbum skips an encounter's server tombstone while a local change is pending, so a parent tombstone from the server
// must reach its encounters here. Each keeps its sync state: the server absorbs the pending push into the tombstone.
// Photos are left to album sync, which also delivers a merge that moves them to another save rather than deleting them.
export function tombstoneEncounters(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  owner: string,
  parent: { savedLocalId: string } | { visitLocalId: string },
  deletedAt: number,
): void {
  tx.update(artworkEncounters)
    .set({ deletedAt })
    .where(
      and(
        eq(artworkEncounters.owner, owner),
        "savedLocalId" in parent
          ? eq(artworkEncounters.savedLocalId, parent.savedLocalId)
          : eq(artworkEncounters.visitLocalId, parent.visitLocalId),
        isNull(artworkEncounters.deletedAt),
      ),
    )
    .run();
}
export function unlinkArtworkVisit(savedLocalId: string, visitLocalId: string, owner = getLocalOwner()) {
  requireWork(savedLocalId, owner);
  requireVisit(visitLocalId, owner);
  db.update(artworkEncounters)
    .set({
      deletedAt: Date.now(),
      syncedAt: null,
      revision: sql`${artworkEncounters.revision} + 1`,
    })
    .where(
      and(
        eq(artworkEncounters.owner, owner),
        eq(artworkEncounters.savedLocalId, savedLocalId),
        eq(artworkEncounters.visitLocalId, visitLocalId),
      ),
    )
    .run();
  requestCollectionSync();
}
// The album sync refuses a whole batch that names a save or visit it does not have, so rows wait for their parents.
function savedOnServer(savedLocalId: SQLWrapper, owner: string) {
  return exists(
    db
      .select({ localId: savedWorks.localId })
      .from(savedWorks)
      .where(and(eq(savedWorks.owner, owner), eq(savedWorks.localId, savedLocalId), serverAccepted(savedWorks))),
  );
}
function visitOnServer(visitLocalId: SQLWrapper, owner: string) {
  return exists(
    db
      .select({ localId: visits.localId })
      .from(visits)
      .where(and(eq(visits.owner, owner), eq(visits.localId, visitLocalId), serverAccepted(visits))),
  );
}
export function pendingAlbum(owner: string, refused: RefusedAlbumRows = { photos: [], encounters: [] }) {
  return {
    photos: db
      .select()
      .from(artworkPhotos)
      .where(
        and(
          eq(artworkPhotos.owner, owner),
          isNull(artworkPhotos.syncedAt),
          savedOnServer(artworkPhotos.savedLocalId, owner),
          or(isNull(artworkPhotos.visitLocalId), visitOnServer(artworkPhotos.visitLocalId, owner)),
          notInArray(artworkPhotos.localId, refused.photos),
        ),
      )
      .limit(25)
      .all(),
    encounters: db
      .select()
      .from(artworkEncounters)
      .where(
        and(
          eq(artworkEncounters.owner, owner),
          isNull(artworkEncounters.syncedAt),
          savedOnServer(artworkEncounters.savedLocalId, owner),
          visitOnServer(artworkEncounters.visitLocalId, owner),
          ...refused.encounters.map((row) =>
            or(
              ne(artworkEncounters.savedLocalId, row.savedLocalId),
              ne(artworkEncounters.visitLocalId, row.visitLocalId),
            ),
          ),
        ),
      )
      .limit(25)
      .all(),
  };
}
export function photoInput(photo: ArtworkPhoto): AlbumPhoto {
  return {
    localId: photo.localId,
    savedLocalId: photo.savedLocalId,
    kind: photo.kind,
    capturedAt: photo.capturedAt,
    caption: photo.caption ?? undefined,
    visitLocalId: photo.visitLocalId ?? undefined,
    deletedAt: photo.deletedAt ?? undefined,
  };
}
export function encounterInput(row: typeof artworkEncounters.$inferSelect): AlbumEncounter {
  return {
    savedLocalId: row.savedLocalId,
    visitLocalId: row.visitLocalId,
    deletedAt: row.deletedAt ?? undefined,
  };
}
export function acknowledgeAlbum(pending: ReturnType<typeof pendingAlbum>, owner: string) {
  db.transaction((tx) => {
    for (const row of pending.photos) {
      tx.update(artworkPhotos)
        .set({ syncedAt: Date.now() })
        .where(
          and(
            eq(artworkPhotos.owner, owner),
            eq(artworkPhotos.localId, row.localId),
            eq(artworkPhotos.revision, row.revision),
          ),
        )
        .run();
    }
    for (const row of pending.encounters) {
      tx.update(artworkEncounters)
        .set({ syncedAt: Date.now() })
        .where(
          and(
            eq(artworkEncounters.owner, owner),
            eq(artworkEncounters.savedLocalId, row.savedLocalId),
            eq(artworkEncounters.visitLocalId, row.visitLocalId),
            eq(artworkEncounters.revision, row.revision),
          ),
        )
        .run();
    }
  });
}
export function applyAlbum(photos: Doc<"artworkPhotos">[], encounters: Doc<"artworkEncounters">[], owner: string) {
  db.transaction((tx) => {
    for (const row of photos) {
      const where = and(eq(artworkPhotos.owner, owner), eq(artworkPhotos.localId, row.localId));
      const existing = tx.select().from(artworkPhotos).where(where).get();
      const fields = {
        ...photoInput({
          ...row,
          caption: row.caption ?? null,
          visitLocalId: row.visitLocalId ?? null,
          deletedAt: row.deletedAt ?? null,
          owner,
          path: null,
          storageId: row.storageId ?? null,
          recoveryStorageId: null,
          syncedAt: row.updatedAt,
          revision: 0,
        }),
        caption: row.caption ?? null,
        visitLocalId: row.visitLocalId ?? null,
        deletedAt: row.deletedAt ?? null,
        storageId: row.storageId ?? null,
        recoveryStorageId: row.storageId ? null : (existing?.recoveryStorageId ?? existing?.storageId ?? null),
        syncedAt: row.updatedAt,
      };
      if (!existing) {
        tx.insert(artworkPhotos)
          .values({ ...fields, owner })
          .run();
      } else if (existing.syncedAt !== null || row.deletedAt !== undefined) {
        tx.update(artworkPhotos).set(fields).where(where).run();
      } else if (row.storageId) {
        tx.update(artworkPhotos).set({ storageId: row.storageId, recoveryStorageId: null }).where(where).run();
      }
    }
    for (const row of encounters) {
      const where = and(
        eq(artworkEncounters.owner, owner),
        eq(artworkEncounters.savedLocalId, row.savedLocalId),
        eq(artworkEncounters.visitLocalId, row.visitLocalId),
      );
      const existing = tx.select().from(artworkEncounters).where(where).get();
      const fields = {
        savedLocalId: row.savedLocalId,
        visitLocalId: row.visitLocalId,
        deletedAt: row.deletedAt ?? null,
        syncedAt: row.updatedAt,
      };
      if (!existing) {
        tx.insert(artworkEncounters)
          .values({ ...fields, owner })
          .run();
      } else if (existing.syncedAt !== null) {
        tx.update(artworkEncounters).set(fields).where(where).run();
      }
    }
  });
}
/** Photos this phone has stored that need an upload, or whose file is gone. */
export function albumPhotoTransfers(owner: string, afterLocalId?: string) {
  const stored = readStoredFiles();
  const photos = db
    .select({ photo: artworkPhotos, cropStorageId: savedWorks.cropStorageId })
    .from(artworkPhotos)
    .innerJoin(
      savedWorks,
      and(eq(savedWorks.owner, artworkPhotos.owner), eq(savedWorks.localId, artworkPhotos.savedLocalId)),
    )
    .where(
      and(
        eq(artworkPhotos.owner, owner),
        afterLocalId === undefined ? undefined : gt(artworkPhotos.localId, afterLocalId),
        isNull(savedWorks.deletedAt),
        serverAccepted(savedWorks),
        isNull(artworkPhotos.deletedAt),
        isNotNull(artworkPhotos.syncedAt),
        or(isNotNull(artworkPhotos.path), isNotNull(artworkPhotos.recoveryStorageId)),
      ),
    )
    .orderBy(asc(artworkPhotos.localId))
    .all();
  return nextPhotoTransfers(photos, ({ photo, cropStorageId }) => {
    if (!photo.storageId && photo.recoveryStorageId) {
      // An old ID alone cannot authorize a download; retain it until a local file or owned backup is available.
      return !photoUnrecoverable(photo, cropStorageId);
    }
    return photoTransferNeeded(photo.path, photo.storageId, "album", stored);
  }).map(({ photo }) => photo);
}
export function updateAlbumTransfer(
  localId: string,
  fields: { storageId?: ArtworkPhoto["storageId"]; path?: string },
  owner: string,
): boolean {
  return (
    db
      .update(artworkPhotos)
      .set({ ...fields, ...(fields.storageId ? { recoveryStorageId: null } : {}) })
      .where(and(eq(artworkPhotos.owner, owner), eq(artworkPhotos.localId, localId), isNull(artworkPhotos.deletedAt)))
      .returning({ localId: artworkPhotos.localId })
      .all().length > 0
  );
}
function livePhotos(owner: string, photoLocalIds: string[]) {
  return db
    .select({ photo: artworkPhotos, cropStorageId: savedWorks.cropStorageId })
    .from(artworkPhotos)
    .innerJoin(
      savedWorks,
      and(eq(savedWorks.owner, artworkPhotos.owner), eq(savedWorks.localId, artworkPhotos.savedLocalId)),
    )
    .where(
      and(
        eq(artworkPhotos.owner, owner),
        isNull(artworkPhotos.deletedAt),
        inArray(artworkPhotos.localId, photoLocalIds),
      ),
    )
    .all();
}
// A publish leaves out photos that can never transfer; they stay in the album.
function unrecoverablePhotoIds(owner: string, photoLocalIds: string[]): Set<string> {
  if (photoLocalIds.length === 0) return new Set();
  return new Set(
    livePhotos(owner, photoLocalIds)
      .filter(({ photo, cropStorageId }) => photoUnrecoverable(photo, cropStorageId))
      .map(({ photo }) => photo.localId),
  );
}
/** A post's photo choices without unrecoverable photos; a work left with none shows its crop. */
export function publishablePhotoSelections<T extends { photoLocalIds: string[] }>(owner: string, selections: T[]): T[] {
  const missing = unrecoverablePhotoIds(
    owner,
    selections.flatMap((row) => row.photoLocalIds),
  );
  return selections.flatMap((row) => {
    const photoLocalIds = row.photoLocalIds.filter((id) => !missing.has(id));
    return photoLocalIds.length > 0 ? [{ ...row, photoLocalIds }] : [];
  });
}
/** Wall pieces keep their place; one whose photo can never transfer hangs its crop instead. */
export function publishableWallItems<T extends { photoLocalId?: string }>(owner: string, items: T[]): T[] {
  const missing = unrecoverablePhotoIds(
    owner,
    items.flatMap((item) => (item.photoLocalId ? [item.photoLocalId] : [])),
  );
  return items.map((item) =>
    item.photoLocalId && missing.has(item.photoLocalId) ? { ...item, photoLocalId: undefined } : item,
  );
}
/** Only wait for the originals, framed crops and album rows the caller needs. Missing files cannot upload. */
export function albumMediaPending(
  owner: string,
  {
    photoLocalIds = [],
    saveLocalIds = [],
    cropSaveLocalIds = [],
  }: {
    photoLocalIds?: string[];
    saveLocalIds?: string[];
    cropSaveLocalIds?: string[];
  },
  unreadableCropPaths?: ReadonlySet<string>,
): boolean {
  if (
    photoLocalIds.length > 0
    && livePhotos(owner, photoLocalIds).some(
      ({ photo, cropStorageId }) =>
        (!photo.storageId || photo.syncedAt === null) && !photoUnrecoverable(photo, cropStorageId),
    )
  ) {
    return true;
  }
  if (cropSaveLocalIds.length > 0) {
    const crops = db
      .select({ path: savedWorks.cropPath })
      .from(savedWorks)
      .where(
        and(
          eq(savedWorks.owner, owner),
          inArray(savedWorks.localId, cropSaveLocalIds),
          isNull(savedWorks.deletedAt),
          isNull(savedWorks.cropStorageId),
        ),
      )
      .all();
    if (crops.some(({ path }) => path && !unreadableCropPaths?.has(path) && photoSourceExists(path, "crop"))) {
      return true;
    }
  }
  if (saveLocalIds.length === 0) return false;
  return (
    hasLegacyAlbumRecovery(owner, saveLocalIds)
    || db
      .select({ localId: artworkPhotos.localId })
      .from(artworkPhotos)
      .where(
        and(
          eq(artworkPhotos.owner, owner),
          inArray(artworkPhotos.savedLocalId, saveLocalIds),
          isNull(artworkPhotos.syncedAt),
        ),
      )
      .limit(1)
      .all().length > 0
    || db
      .select({ localId: artworkEncounters.savedLocalId })
      .from(artworkEncounters)
      .where(
        and(
          eq(artworkEncounters.owner, owner),
          inArray(artworkEncounters.savedLocalId, saveLocalIds),
          isNull(artworkEncounters.syncedAt),
        ),
      )
      .limit(1)
      .all().length > 0
  );
}
export function deletedAlbumPhotoFiles(owner: string) {
  return db
    .select({
      localId: artworkPhotos.localId,
      path: artworkPhotos.path,
      capture: {
        photoPath: pendingScans.photoPath,
        cropPath: pendingScans.cropPath,
        labelPhotoPath: pendingScans.labelPhotoPath,
      },
    })
    .from(artworkPhotos)
    .leftJoin(
      pendingScans,
      and(
        eq(pendingScans.owner, artworkPhotos.owner),
        eq(sql`coalesce(${pendingScans.savedPhotoLocalId}, ${pendingScans.localId})`, artworkPhotos.localId),
        not(hasLiveCapturePhoto()),
      ),
    )
    .where(
      and(
        eq(artworkPhotos.owner, owner),
        isNotNull(artworkPhotos.deletedAt),
        or(isNotNull(artworkPhotos.path), isNotNull(pendingScans.localId)),
      ),
    )
    .limit(20)
    .all();
}

export function hasLiveCapturePhoto() {
  const photo = alias(artworkPhotos, "liveCapturePhoto");
  return exists(
    db
      .select({ localId: photo.localId })
      .from(photo)
      .where(and(eq(photo.owner, pendingScans.owner), eq(photo.path, pendingScans.photoPath), isNull(photo.deletedAt))),
  );
}

export function clearDeletedAlbumPhotoPath(
  localId: string,
  owner: string,
  capture?: Pick<PendingScan, "photoPath" | "cropPath" | "labelPhotoPath"> | null,
) {
  db.transaction((tx) => {
    const deleted = tx
      .update(artworkPhotos)
      .set({ path: null })
      .where(
        and(eq(artworkPhotos.owner, owner), eq(artworkPhotos.localId, localId), isNotNull(artworkPhotos.deletedAt)),
      )
      .returning({ localId: artworkPhotos.localId })
      .all();
    if (deleted.length === 0 || !capture) return;
    tx.delete(pendingScans)
      .where(
        and(
          eq(pendingScans.owner, owner),
          eq(sql`coalesce(${pendingScans.savedPhotoLocalId}, ${pendingScans.localId})`, localId),
          eq(pendingScans.photoPath, capture.photoPath),
          eq(pendingScans.cropPath, capture.cropPath),
          capture.labelPhotoPath === null
            ? isNull(pendingScans.labelPhotoPath)
            : eq(pendingScans.labelPhotoPath, capture.labelPhotoPath),
          not(hasLiveCapturePhoto()),
        ),
      )
      .run();
  });
}

export function selectAllArtworkPhotos(owner = getLocalOwner()) {
  return db
    .select()
    .from(artworkPhotos)
    .where(and(eq(artworkPhotos.owner, owner), isNull(artworkPhotos.deletedAt)))
    .orderBy(asc(artworkPhotos.capturedAt), asc(artworkPhotos.localId));
}

/** Which of these photos the owner still has, with the artwork each belongs to. */
export function selectPhotoLinks(localIds: string[], owner = getLocalOwner()) {
  return db
    .select({ localId: artworkPhotos.localId, savedLocalId: artworkPhotos.savedLocalId })
    .from(artworkPhotos)
    .where(
      and(eq(artworkPhotos.owner, owner), isNull(artworkPhotos.deletedAt), inArray(artworkPhotos.localId, localIds)),
    );
}

export function saveArtworkSession(
  savedLocalId: string,
  newWork: NewSavedWork | undefined,
  photos: (AlbumPhoto & { path: string })[],
  visitLocalId: string | undefined,
  owner: string,
) {
  if (!newWork) requireWork(savedLocalId, owner);
  if (visitLocalId) requireVisit(visitLocalId, owner);
  const currentPhotos = newWork ? [] : selectArtworkPhotos(savedLocalId, owner).all();
  if (
    currentPhotos.length
      + photos.filter((photo) => !currentPhotos.some((current) => current.localId === photo.localId)).length
    > 100
  ) {
    throw new Error("An artwork can hold 100 photos");
  }
  db.transaction((tx) => {
    if (newWork) {
      tx.insert(savedWorks)
        .values({
          ...newWork,
          owner,
          cropPhotoLocalId:
            newWork.cropPhotoLocalId
            ?? (newWork.cropPath
              ? photos.find((photo) => photo.path === (newWork.photoPath ?? newWork.cropPath))?.localId
              : undefined),
        })
        .run();
    }
    for (const photo of photos) {
      const existing = tx
        .select()
        .from(artworkPhotos)
        .where(and(eq(artworkPhotos.owner, owner), eq(artworkPhotos.localId, photo.localId)))
        .get();
      if (existing && existing.savedLocalId !== savedLocalId) {
        throw new Error("Photo belongs to another artwork");
      }
      if (!existing) {
        tx.insert(artworkPhotos)
          .values({ ...photo, savedLocalId, owner })
          .run();
      }
    }
    if (visitLocalId) {
      tx.insert(artworkEncounters)
        .values({ owner, savedLocalId, visitLocalId })
        .onConflictDoUpdate({
          target: [artworkEncounters.owner, artworkEncounters.savedLocalId, artworkEncounters.visitLocalId],
          set: {
            deletedAt: null,
            syncedAt: null,
            revision: sql`${artworkEncounters.revision} + 1`,
          },
        })
        .run();
    }
  });
  requestCollectionSync();
}
