import { Stack, useRouter } from "expo-router";

import { Gallery } from "@/constants/theme";
import type { ArtworkPhoto, SavedWork } from "@/db/schema";

import { adjustCropMenuItem, openPhotoDetails } from "./photo-actions";
import { savedWorkActions } from "./saved-work-actions";

/**
 * Header actions for an owned artwork: share the photo, and the overflow menu with editing and removal. They show,
 * disabled, before the artwork has loaded, so the header is complete from the push's first frame.
 */
export function SavedWorkToolbar({
  work,
  visitId,
  photo,
  imageFailed = false,
}: {
  work?: SavedWork;
  visitId?: string;
  photo?: ArtworkPhoto;
  imageFailed?: boolean;
}) {
  const router = useRouter();
  const actions = work && savedWorkActions(work, { visitId, onRemoved: () => router.back() });
  return (
    <Stack.Toolbar placement="right">
      <Stack.Toolbar.Button
        icon="square.and.arrow.up"
        accessibilityLabel="Share artwork"
        tintColor={Gallery.ink}
        disabled={actions?.share.disabled ?? true}
        onPress={() => actions?.share.run()}
      >
        Share
      </Stack.Toolbar.Button>
      <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel="More options" tintColor={Gallery.ink} disabled={!actions}>
        {photo && adjustCropMenuItem(photo, imageFailed)}
        {photo && (
          <Stack.Toolbar.MenuAction icon="photo" onPress={() => openPhotoDetails(photo)}>
            Photo Details
          </Stack.Toolbar.MenuAction>
        )}
        {actions?.edits.map((action) => (
          <Stack.Toolbar.MenuAction key={action.name} icon={action.icon} onPress={action.run}>
            {action.label}
          </Stack.Toolbar.MenuAction>
        ))}
        <Stack.Toolbar.Menu inline>
          {actions && (
            <Stack.Toolbar.MenuAction icon={actions.remove.icon} destructive onPress={actions.remove.run}>
              {actions.remove.label}
            </Stack.Toolbar.MenuAction>
          )}
        </Stack.Toolbar.Menu>
      </Stack.Toolbar.Menu>
    </Stack.Toolbar>
  );
}
