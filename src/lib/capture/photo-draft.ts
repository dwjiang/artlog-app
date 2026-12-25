import { eq } from "drizzle-orm";

import { db } from "@/db/client";
import { findCapturePhoto } from "@/db/repos/artwork-album";
import { settings } from "@/db/schema";
import { reportError } from "@/lib/observability";
import type { SaveResultInput } from "@/lib/result/save";
import type { PhotoKind } from "@/shared/collection/album";

import type { Id } from "../../../convex/_generated/dataModel";

export type DraftPhoto = {
  localId: string;
  path: string;
  kind: PhotoKind;
  capturedAt: number;
  caption?: string;
  review?: "checking" | "conflict" | "uncertain";
  recognized?: {
    title: string;
    artist: string;
    objectId: Id<"objects">;
    artworkId: Id<"artworks">;
  };
};
/** Where one capture saves: no visit, an existing visit, or the visit at a museum that starts or resumes with the save. */
export type CaptureVisitChoice =
  | { kind: "none" }
  | { kind: "visit"; localId: string }
  | { kind: "venue"; venueId: Id<"museums"> };
export type PhotoSessionDraft = {
  photos: DraftPhoto[];
  primaryKind?: PhotoKind;
  visit?: CaptureVisitChoice;
  saveInput?: SaveResultInput;
};

/** Any review left on a photo blocks saving until the owner keeps it or saves it separately. */
export function hasUnreviewedPhotos(photos: readonly DraftPhoto[]): boolean {
  return photos.some((photo) => !!photo.review);
}

export function keepPhoto({ review: _review, recognized: _recognized, ...photo }: DraftPhoto): DraftPhoto {
  return photo;
}

/** Only a full view is checked against the artwork, so its review follows the kind. */
export function withPhotoKind(photo: DraftPhoto, kind: PhotoKind): DraftPhoto {
  if (photo.kind === kind) return photo;
  const kept = keepPhoto(photo);
  // A full view that skipped the recognition check waits for the owner's confirmation, like one past the check cap.
  return kind === "full" ? { ...kept, kind, review: "uncertain" } : { ...kept, kind };
}

/** A check runs only inside the add-photos operation that wrote `checking`, so once that ends it can't finish. */
export function settleInterruptedCheck(photo: DraftPhoto): DraftPhoto {
  return photo.review === "checking" ? { ...photo, review: "uncertain" } : photo;
}

function key(owner: string, draftId: string) {
  return `photoDraft:${owner}:${draftId}`;
}
export function readPhotoSession(owner: string, draftId: string): PhotoSessionDraft {
  const value = db
    .select()
    .from(settings)
    .where(eq(settings.key, key(owner, draftId)))
    .get()?.value;
  if (!value) return { photos: [] };
  try {
    const parsed = JSON.parse(value) as PhotoSessionDraft;
    return {
      ...parsed,
      photos: Array.isArray(parsed.photos)
        ? parsed.photos
            .filter(
              (photo) =>
                typeof photo?.localId === "string"
                && typeof photo?.path === "string"
                && ["full", "detail", "label"].includes(photo?.kind)
                && Number.isFinite(photo?.capturedAt),
            )
            // Only a full view carries a review, and no check outlives the operation that started it.
            .map((photo) => (photo.kind === "full" ? settleInterruptedCheck(photo) : keepPhoto(photo)))
        : [],
    };
  } catch (error) {
    reportError(error, "capture.restore_photo_draft");
    return { photos: [] };
  }
}
export function readPhotoDraft(owner: string, draftId: string): DraftPhoto[] {
  return readPhotoSession(owner, draftId).photos;
}
export function updatePhotoSession(owner: string, draftId: string, patch: Partial<PhotoSessionDraft>) {
  const value = JSON.stringify({
    ...readPhotoSession(owner, draftId),
    ...patch,
  });
  db.insert(settings)
    .values({ key: key(owner, draftId), value })
    .onConflictDoUpdate({ target: settings.key, set: { value } })
    .run();
}
export function writePhotoDraft(owner: string, draftId: string, photos: DraftPhoto[]) {
  updatePhotoSession(owner, draftId, { photos });
}

const changeListeners = new Set<(draftKey: string, photos: DraftPhoto[]) => void>();

/** Calls `listener` with the photos after every `changePhotoDraft` of this draft. */
export function onPhotoDraftChange(owner: string, draftId: string, listener: (photos: DraftPhoto[]) => void) {
  const onChange = (draftKey: string, photos: DraftPhoto[]) => {
    if (draftKey === key(owner, draftId)) listener(photos);
  };
  changeListeners.add(onChange);
  return () => {
    changeListeners.delete(onChange);
  };
}
/** An import can outlive its screen, so a change applies to the photos stored now, never to a copy read earlier. */
export function changePhotoDraft(owner: string, draftId: string, change: (stored: DraftPhoto[]) => DraftPhoto[]) {
  const photos = change(readPhotoDraft(owner, draftId));
  writePhotoDraft(owner, draftId, photos);
  for (const listener of changeListeners) listener(key(owner, draftId), photos);
}
export function clearPhotoDraft(owner: string, draftId: string) {
  db.delete(settings)
    .where(eq(settings.key, key(owner, draftId)))
    .run();
}

export function isLabelCapture(capture: { localId: string; owner: string; photoPath: string }) {
  return (
    readPhotoSession(capture.owner, capture.photoPath).primaryKind === "label"
    || findCapturePhoto(capture.localId, capture.owner)?.kind === "label"
  );
}
