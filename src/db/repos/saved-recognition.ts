import { and, eq, isNull, ne, sql } from "drizzle-orm";

import { db } from "@/db/client";
import { artworkPhotos, pendingScans, savedWorks, settings } from "@/db/schema";

import { serverAccepted } from "./server-accepted";

export const recognitionSyncKey = (owner: string, localId: string) => `recognitionSync:${owner}:${localId}`;

export function pendingSavedRecognition(owner: string, localId?: string) {
  const photos = db
    .select({
      localId: savedWorks.localId,
      savedAt: savedWorks.savedAt,
      photoId: sql`${artworkPhotos.localId}`.as("photoId"),
      path: artworkPhotos.path,
      photoRow: sql`${artworkPhotos}.rowid`.as("photoRow"),
    })
    .from(savedWorks)
    .innerJoin(
      artworkPhotos,
      and(eq(artworkPhotos.owner, savedWorks.owner), eq(artworkPhotos.savedLocalId, savedWorks.localId)),
    )
    .leftJoin(
      settings,
      eq(settings.key, sql`'recognitionSync:' || ${savedWorks.owner} || ':' || ${savedWorks.localId}`),
    )
    .where(
      and(
        eq(savedWorks.owner, owner),
        localId ? eq(savedWorks.localId, localId) : undefined,
        isNull(savedWorks.deletedAt),
        // The server refuses a saved scan for a save it does not have yet.
        serverAccepted(savedWorks),
        isNull(artworkPhotos.deletedAt),
        ne(artworkPhotos.kind, "label"),
        isNull(settings.key),
      ),
    );
  const scans = db
    .select({
      sourceLocalId: sql`${pendingScans.localId}`.as("sourceLocalId"),
      photoId: sql`cast(coalesce(${pendingScans.savedPhotoLocalId}, ${pendingScans.localId}) as text)`.as("photoId"),
      photoPath: pendingScans.photoPath,
      status: pendingScans.status,
      capturedAt: pendingScans.capturedAt,
      scanRow: sql`${pendingScans}.rowid`.as("scanRow"),
    })
    .from(pendingScans)
    .where(and(eq(pendingScans.owner, owner), sql`exists (select 1 from photos)`));
  // Joining on "photoId OR path" cannot use an index and would compare every photo with every scan. Materialized
  // rows let SQLite index each half; the cast gives the computed ID the text type that index needs.
  // `json_group_array(... order by ...) ->> 0` takes the first matching scan in that order.
  return db.all<{ localId: string; sourceLocalId: string }>(sql`
    with photos as materialized ${photos}, scans as materialized ${scans},
    matches as (
      select * from photos join scans on scans.photoId = photos.photoId
      union all
      select * from photos join scans on scans.photoPath = photos.path
    )
    select localId, json_group_array(sourceLocalId order by photoRow, status, capturedAt, scanRow) ->> 0 as sourceLocalId
    from matches
    group by localId
    order by savedAt, localId
    limit 20
  `);
}
