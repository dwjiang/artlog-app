import { router, Stack } from "expo-router";

import type { ArtworkPhoto } from "@/db/schema";

function photoParams(photo: ArtworkPhoto) {
  return { savedId: photo.savedLocalId, photoId: photo.localId };
}

export function openPhotoDetails(photo: ArtworkPhoto) {
  router.push({ pathname: "/photo-details", params: photoParams(photo) });
}

// Expo Router only recognizes MenuAction elements directly inside a toolbar menu.
export function adjustCropMenuItem(photo: ArtworkPhoto, imageFailed: boolean) {
  if (!photo.path || imageFailed || photo.kind === "label") return null;
  return (
    <Stack.Toolbar.MenuAction
      icon="crop"
      onPress={() => router.push({ pathname: "/adjust-crop", params: photoParams(photo) })}
    >
      Adjust Artwork Crop
    </Stack.Toolbar.MenuAction>
  );
}
