import { router, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";

import { GalleryButton } from "@/components/collection/gallery-button";
import { useLocalOwner } from "@/lib/account/owner-store";
import { readPhotoDraft, updatePhotoSession } from "@/lib/capture/photo-draft";
import type { SaveResultInput } from "@/lib/result/save";
import { draftFromCandidate, type SnapshotDraft } from "@/lib/result/snapshot";

type CapturePhotosProps = {
  input?: Omit<SaveResultInput, "draft">;
  disabled: boolean;
  readDraft: () => SnapshotDraft | null;
};

export function CapturePhotosButton(props: CapturePhotosProps) {
  const { photoCount, open, unavailable } = useCapturePhotos(props);
  return (
    <GalleryButton
      label={photoCount > 1 ? `${photoCount} photos · Add or review` : "Add photos"}
      icon="photo.badge.plus"
      disabled={unavailable}
      onPress={open}
    />
  );
}

export function useCapturePhotos({ input, disabled, readDraft }: CapturePhotosProps) {
  const owner = useLocalOwner();
  const path = input?.capture.photoPath;
  const [added, setAdded] = useState(0);
  useFocusEffect(
    useCallback(() => {
      setAdded(path ? readPhotoDraft(owner, path).length : 0);
    }, [owner, path]),
  );
  return {
    photoCount: added + 1,
    unavailable: disabled || !input,
    open: () => {
      if (!input || !path) return;
      const draft = readDraft();
      const saveInput = draft ? { ...input, draft } : { ...input, draft: draftFromCandidate(), view: undefined };
      updatePhotoSession(owner, path, { saveInput });
      router.push({
        pathname: "/add-photos",
        params: {
          draftId: path,
          title: saveInput.draft.title,
          objectId: saveInput.view?.primary?.objectId,
          visitId: saveInput.capture.visitLocalId ?? undefined,
        },
      });
    },
  };
}
