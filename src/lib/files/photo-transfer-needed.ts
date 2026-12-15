import { File, Paths } from "expo-file-system";

import type { ArtworkPhoto } from "@/db/schema";
import { reportTransferFailure } from "@/lib/account/photo-transfer-failures";
import { tagFailure } from "@/lib/failure-step";

import { originalFile } from "./photo-original";

export function photoSourceExists(path: string | null, kind: "album" | "crop"): boolean {
  if (!path) return false;
  const file = new File(Paths.document, path);
  return file.exists || (kind === "album" && originalFile(file.uri).exists);
}

/**
 * Whether a sweep can still move this photo. A photo kept only on this phone whose file is gone can never upload, so it
 * stays out of the sweeps instead of failing each one and holding the whole transfer queue in backoff.
 */
export function photoTransferNeeded(path: string | null, storageId: string | null, kind: "crop" | "album"): boolean {
  if (storageId) return !photoSourceExists(path, kind);
  if (!path) return false;
  if (photoSourceExists(path, kind)) return true;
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
