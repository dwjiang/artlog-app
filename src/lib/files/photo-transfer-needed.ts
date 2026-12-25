import { File, Paths } from "expo-file-system";

import type { ArtworkPhoto } from "@/db/schema";
import { reportTransferFailure } from "@/lib/account/photo-transfer-failures";
import { tagFailure } from "@/lib/failure-step";

import { originalFile } from "./photo-original";
import type { StoredFiles } from "./stored-files";

const BATCH = 20;

/** The next batch of a sweep. It stops once full, so files that are missing are not all looked for before each batch. */
export function nextPhotoTransfers<T>(rows: T[], needed: (row: T) => boolean): T[] {
  const batch: T[] = [];
  for (const row of rows) {
    if (needed(row)) batch.push(row);
    if (batch.length === BATCH) break;
  }
  return batch;
}

export function photoSourceExists(path: string | null, kind: "album" | "crop", stored?: StoredFiles): boolean {
  if (!path) return false;
  if (stored?.(path)) return true;
  const file = new File(Paths.document, path);
  return file.exists || (kind === "album" && originalFile(file.uri).exists);
}

/**
 * Whether a sweep can still move this photo. A photo kept only on this phone whose file is gone can never upload, so it
 * stays out of the sweeps instead of failing each one and holding the whole transfer queue in backoff.
 */
export function photoTransferNeeded(
  path: string | null,
  storageId: string | null,
  kind: "crop" | "album",
  stored?: StoredFiles,
): boolean {
  if (storageId) return !photoSourceExists(path, kind, stored);
  if (!path) return false;
  if (photoSourceExists(path, kind, stored)) return true;
  const missing = new Error("Photo file is missing");
  tagFailure(missing, { step: "read_source", source_exists: false });
  reportTransferFailure(missing, kind, "upload");
  return false;
}

/**
 * An album photo whose file on this phone or server copy is gone, with no crop backup to restore it from. It stays in
 * the album, but it is never pending: publishers leave it out instead of waiting for a transfer that cannot happen.
 * A row that never had a source here is still waiting for the phone that took it to upload its bytes.
 */
export function photoUnrecoverable(
  photo: Pick<ArtworkPhoto, "path" | "storageId" | "recoveryStorageId">,
  cropStorageId: string | null,
): boolean {
  return (
    !photo.storageId
    && (photo.path !== null || photo.recoveryStorageId !== null)
    && !photoSourceExists(photo.path, "album")
    && (!photo.recoveryStorageId || photo.recoveryStorageId !== cropStorageId)
  );
}
