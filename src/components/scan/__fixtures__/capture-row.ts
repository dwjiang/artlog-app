import type { PendingScan } from "@/db/schema";

/** A queued scan as this phone stores it, without a museum or visit unless a test gives it one. */
export function captureRow(localId: string, fields: Partial<PendingScan> = {}): PendingScan {
  return {
    owner: "device:test-installation",
    localId,
    photoPath: `photos/${localId}.jpg`,
    cropPath: `crops/${localId}.jpg`,
    cropCorners: null,
    modelCropGeometry: null,
    savedPhotoLocalId: null,
    vector: [0.1],
    descriptors: new ArrayBuffer(0),
    keypoints: new ArrayBuffer(0),
    alternates: null,
    modelVersion: "m",
    attemptModelVersion: "m",
    venueId: null,
    visitId: null,
    visitLocalId: null,
    capturedAt: 1,
    labelPhotoPath: null,
    qrUrl: null,
    status: "queued",
    attempts: 0,
    lastError: null,
    scanId: null,
    createdAt: 1,
    ...fields,
  };
}
