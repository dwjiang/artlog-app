import { and, asc, desc, eq, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";

import { db } from "@/db/client";
import {
  artworkPhotos,
  offlineScanResults,
  pendingScans,
  type NewPendingScan,
  type PendingScan,
  type PendingScanStatus,
} from "@/db/schema";
import { getLocalOwner } from "@/lib/account/owner-store";

import type { Id } from "../../../convex/_generated/dataModel";
import { requireVisitMembership } from "./visit-membership";

export const MAX_IDENTIFY_ATTEMPTS = 5;
export const MAX_LABEL_ATTEMPTS = 5;
export type PendingLabel = { labelPhotoPath?: string; qrUrl?: string };

export type ScanFeatureUpdate = Pick<PendingScan, "vector" | "descriptors" | "keypoints" | "modelVersion">;

// `attempts` and `lastError` count identification until the row is identified, and its label task after that.
const labelTaskReset = {
  attempts: sql`case when ${pendingScans.status} = 'identified' then 0 else ${pendingScans.attempts} end`,
  lastError: sql`case when ${pendingScans.status} = 'identified' then null else ${pendingScans.lastError} end`,
};

export async function enqueuePendingScan(row: NewPendingScan, owner = getLocalOwner()): Promise<void> {
  requireVisitMembership(owner, row);
  db.insert(pendingScans)
    .values({ ...row, owner })
    .run();
}

/** The row as a query for `useLiveQuery`; `getPendingScan` reads it once. */
export function selectPendingScan(localId: string, owner = getLocalOwner()) {
  return db
    .select()
    .from(pendingScans)
    .where(and(eq(pendingScans.owner, owner), eq(pendingScans.localId, localId)));
}

export async function getPendingScan(localId: string, owner = getLocalOwner()): Promise<PendingScan | undefined> {
  return selectPendingScan(localId, owner).get();
}

export function selectCaptureForScan(scanId: Id<"scans">, owner = getLocalOwner()) {
  return db
    .select()
    .from(pendingScans)
    .where(and(eq(pendingScans.owner, owner), eq(pendingScans.scanId, scanId)));
}

export async function getCaptureForScan(
  scanId: Id<"scans">,
  owner = getLocalOwner(),
): Promise<PendingScan | undefined> {
  return selectCaptureForScan(scanId, owner).get();
}

export function captureQuery(scanId: string, owner = getLocalOwner()) {
  return db
    .select()
    .from(pendingScans)
    .where(
      and(
        eq(pendingScans.owner, owner),
        scanId.startsWith("local-")
          ? eq(pendingScans.localId, scanId.slice("local-".length))
          : eq(pendingScans.scanId, scanId as Id<"scans">),
      ),
    )
    .limit(1);
}

export async function listPendingLabels(owner = getLocalOwner()): Promise<PendingScan[]> {
  return db
    .select()
    .from(pendingScans)
    .where(
      and(
        eq(pendingScans.owner, owner),
        eq(pendingScans.status, "identified"),
        isNotNull(pendingScans.scanId),
        or(isNotNull(pendingScans.labelPhotoPath), isNotNull(pendingScans.qrUrl)),
        lt(pendingScans.attempts, MAX_LABEL_ATTEMPTS),
      ),
    )
    .orderBy(asc(pendingScans.capturedAt), asc(pendingScans.localId));
}

function matchingLabel(localId: string, label: PendingLabel, owner: string) {
  return and(
    and(eq(pendingScans.owner, owner), eq(pendingScans.localId, localId)),
    label.labelPhotoPath ? eq(pendingScans.labelPhotoPath, label.labelPhotoPath) : isNull(pendingScans.labelPhotoPath),
    label.qrUrl ? eq(pendingScans.qrUrl, label.qrUrl) : isNull(pendingScans.qrUrl),
  );
}

export async function clearPendingLabel(localId: string, label: PendingLabel, owner = getLocalOwner()): Promise<void> {
  await db
    .update(pendingScans)
    .set({ labelPhotoPath: null, qrUrl: null, ...labelTaskReset })
    .where(matchingLabel(localId, label, owner));
}

/** A `final` failure would repeat on every run, so it stops the label task at once. */
export async function recordLabelFailure(
  localId: string,
  error: string,
  { countAttempt, final = false }: { countAttempt: boolean; final?: boolean },
  owner = getLocalOwner(),
) {
  const row = await getPendingScan(localId, owner);
  // Crop correction can replace the scan while its previous request is still in flight.
  if (!row) return { status: "failed" as const, attempts: 0 };
  const attempts = final ? Math.max(row.attempts, MAX_LABEL_ATTEMPTS) : row.attempts + (countAttempt ? 1 : 0);
  await db
    .update(pendingScans)
    .set({ attempts, lastError: error })
    .where(and(eq(pendingScans.owner, owner), eq(pendingScans.localId, localId)));
  // This is the label task's retry status; identification remains complete.
  return {
    status: attempts >= MAX_LABEL_ATTEMPTS ? ("failed" as const) : ("queued" as const),
    attempts,
  };
}

/** Resumes a stopped label task; a label waiting on a failed identification queues the identification again. */
export async function retryPendingLabel(localId: string, owner = getLocalOwner()): Promise<void> {
  await retryPendingScan(localId, owner);
  await db
    .update(pendingScans)
    .set({ attempts: 0, lastError: null })
    .where(
      and(eq(pendingScans.owner, owner), eq(pendingScans.localId, localId), eq(pendingScans.status, "identified")),
    );
}

/** Viewing a scan does not save it. Album tombstones keep previously saved captures out too. */
export function pendingScansQuery(owner = getLocalOwner()) {
  return db
    .select({
      owner: pendingScans.owner,
      localId: pendingScans.localId,
      scanId: pendingScans.scanId,
      photoPath: pendingScans.photoPath,
      cropPath: pendingScans.cropPath,
      capturedAt: pendingScans.capturedAt,
      status: pendingScans.status,
      labelPhotoPath: pendingScans.labelPhotoPath,
      qrUrl: pendingScans.qrUrl,
    })
    .from(pendingScans)
    .leftJoin(
      artworkPhotos,
      and(
        eq(artworkPhotos.owner, pendingScans.owner),
        eq(artworkPhotos.localId, sql`coalesce(${pendingScans.savedPhotoLocalId}, ${pendingScans.localId})`),
      ),
    )
    .where(and(eq(pendingScans.owner, owner), isNull(artworkPhotos.localId)))
    .orderBy(desc(pendingScans.capturedAt), desc(pendingScans.localId));
}

export type RecentScan = Awaited<ReturnType<typeof pendingScansQuery>>[number];

/** Rows the flusher should send, oldest first; a model update gives failed rows another run. */
export async function listFlushable(modelVersion: string, owner = getLocalOwner()): Promise<PendingScan[]> {
  return db
    .select()
    .from(pendingScans)
    .where(
      and(
        eq(pendingScans.owner, owner),
        or(
          eq(pendingScans.status, "queued"),
          and(eq(pendingScans.status, "failed"), ne(pendingScans.attemptModelVersion, modelVersion)),
        ),
      ),
    )
    .orderBy(asc(pendingScans.capturedAt), asc(pendingScans.localId));
}

export async function markIdentifying(localId: string, owner = getLocalOwner()): Promise<boolean> {
  return (
    db
      .update(pendingScans)
      .set({ status: "identifying" })
      .where(and(eq(pendingScans.owner, owner), eq(pendingScans.localId, localId), eq(pendingScans.status, "queued")))
      .returning({ localId: pendingScans.localId })
      .all().length > 0
  );
}

export async function markIdentified(localId: string, scanId: Id<"scans">, owner = getLocalOwner()): Promise<void> {
  await db
    .update(pendingScans)
    .set({ status: "identified", scanId, attempts: 0, lastError: null, alternates: null })
    .where(and(eq(pendingScans.owner, owner), eq(pendingScans.localId, localId)));
}

export async function markFailed(
  localId: string,
  error: string,
  scanId?: Id<"scans">,
  owner = getLocalOwner(),
): Promise<void> {
  await db
    .update(pendingScans)
    .set({ status: "failed", lastError: error, ...(scanId ? { scanId } : {}) })
    .where(and(eq(pendingScans.owner, owner), eq(pendingScans.localId, localId)));
}

/**
 * Returns the row to the queue; counted attempts give up at `MAX_IDENTIFY_ATTEMPTS`. A failure reported once the row is
 * identified, by a late sender or a step after the result, leaves the row and its label retries alone.
 */
export async function recordAttemptFailure(
  localId: string,
  error: string,
  { countAttempt }: { countAttempt: boolean },
  owner = getLocalOwner(),
): Promise<{ status: PendingScanStatus; attempts: number }> {
  const row = await getPendingScan(localId, owner);
  if (!row) return { status: "failed" as const, attempts: 0 };
  if (row.status === "identified") return { status: row.status, attempts: row.attempts };
  const attempts = row.attempts + (countAttempt ? 1 : 0);
  const status: PendingScanStatus = attempts >= MAX_IDENTIFY_ATTEMPTS ? "failed" : "queued";
  await db
    .update(pendingScans)
    .set({ status, attempts, lastError: error })
    .where(
      and(eq(pendingScans.owner, owner), eq(pendingScans.localId, localId), ne(pendingScans.status, "identified")),
    );
  return { status, attempts };
}

/** No identify call survives a process restart: rows left `identifying` go back to the queue. */
export async function requeueInterrupted(owner = getLocalOwner()): Promise<void> {
  await db
    .update(pendingScans)
    .set({ status: "queued" })
    .where(and(eq(pendingScans.owner, owner), eq(pendingScans.status, "identifying")));
}

export async function retryPendingScan(localId: string, owner = getLocalOwner()): Promise<void> {
  await db
    .update(pendingScans)
    .set({ status: "queued", attempts: 0, lastError: null })
    .where(
      and(and(eq(pendingScans.owner, owner), eq(pendingScans.localId, localId)), eq(pendingScans.status, "failed")),
    );
}

export async function resetAttemptsForModel(
  localId: string,
  attemptModelVersion: string,
  owner = getLocalOwner(),
): Promise<void> {
  await db
    .update(pendingScans)
    .set({
      attemptModelVersion,
      status: "queued",
      attempts: 0,
      lastError: null,
    })
    .where(and(eq(pendingScans.owner, owner), eq(pendingScans.localId, localId)));
}

export async function updateFeatures(
  localId: string,
  features: ScanFeatureUpdate,
  owner = getLocalOwner(),
): Promise<void> {
  await db
    .delete(offlineScanResults)
    .where(and(eq(offlineScanResults.owner, owner), eq(offlineScanResults.localId, localId)));
  await db
    .update(pendingScans)
    .set({
      ...features,
      // The other crops' files are gone, so they cannot be read again with the new model.
      alternates: null,
      attemptModelVersion: features.modelVersion,
      status: "queued",
      attempts: 0,
      lastError: null,
    })
    .where(and(eq(pendingScans.owner, owner), eq(pendingScans.localId, localId)));
}

export async function setLabelPhoto(localId: string, labelPhotoPath: string, owner = getLocalOwner()): Promise<void> {
  await db
    .update(pendingScans)
    .set({ labelPhotoPath, qrUrl: null, ...labelTaskReset })
    .where(and(eq(pendingScans.owner, owner), eq(pendingScans.localId, localId)));
}

export async function setQrUrl(localId: string, qrUrl: string, owner = getLocalOwner()): Promise<void> {
  await db
    .update(pendingScans)
    .set({ qrUrl, labelPhotoPath: null, ...labelTaskReset })
    .where(and(eq(pendingScans.owner, owner), eq(pendingScans.localId, localId)));
}

export async function deletePendingScan(localId: string, owner = getLocalOwner()): Promise<void> {
  await db.delete(pendingScans).where(and(eq(pendingScans.owner, owner), eq(pendingScans.localId, localId)));
}
