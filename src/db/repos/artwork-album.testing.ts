import { getLocalOwner } from "@/lib/account/owner-store";

import { saveArtworkSession } from "./artwork-album";

type SessionPhoto = Parameters<typeof saveArtworkSession>[2][number];

/** Adds one photo to a saved artwork as a capture session does, linking the visit it was taken on. */
export function addArtworkPhoto(photo: SessionPhoto, owner = getLocalOwner()) {
  saveArtworkSession(photo.savedLocalId, undefined, [photo], photo.visitLocalId ?? undefined, owner);
}
