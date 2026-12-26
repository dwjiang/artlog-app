import { useAuthToken } from "@convex-dev/auth/react";
import { useEffect, useState } from "react";
import { Image } from "react-native";

import { selectAllArtworkPhotos } from "@/db/repos/artwork-album";
import type { SavedWork } from "@/db/schema";
import { useLiveQuery } from "@/db/use-live-query";
import { useReportError } from "@/hooks/use-report-error";
import { captureOwner, useLocalOwner, useOwnerGeneration, useServerScope } from "@/lib/account/owner-store";
import { captureFileUri } from "@/lib/files/photos";
import { convexErrorCode } from "@/lib/network-error";
import { reportError } from "@/lib/observability";
import { useSocialQuery } from "@/lib/social/use-social-query";
import { socialErrorMessage } from "@/shared/social/errors";
import type { WallPiece } from "@/shared/wall/arrangement";

import { api } from "../../../convex/_generated/api";
import { publishClaimedWall } from "./claimed-wall";
import { useArtworkFrames } from "./use-artwork-frames";
import { useWallRepository } from "./use-wall-repository";
import type { WallDraft } from "./wall-layout";
import type { OwnerWall } from "./wall-transport";

// Only an account's wall is published; a signed-out wall stays on this iPhone.
function isPublished(wall: OwnerWall | WallDraft | null): wall is OwnerWall {
  return !!wall && "profileId" in wall;
}

async function measureAspect(path: string) {
  try {
    const size = await Image.getSize(captureFileUri(path));
    return size.width / size.height;
  } catch {
    return 1;
  }
}

function loadFailure(cause: unknown, signedIn: boolean) {
  const profileRequired = convexErrorCode(cause) === "profile_required";
  return {
    profileRequired,
    error: profileRequired
      ? undefined
      : signedIn
        ? (socialErrorMessage(cause) ?? "Your wall could not load. Check your connection and try again.")
        : "Your wall could not load. Try again.",
  };
}

export function useCollectionWall(works: readonly SavedWork[]) {
  const owner = useLocalOwner();
  const generation = useOwnerGeneration();
  const serverScope = useServerScope();
  const token = useAuthToken();
  const state = useWallRepository();
  const signedIn = owner.startsWith("account:");
  const [newProfileId, setNewProfileId] = useState<string>();
  // Identifies the wall read the effect owes for the current owner session; an account's is unset until it can be read.
  // A token rotation alone keeps the session valid, so it must not trigger another read.
  const loadKey = !signedIn || (token && serverScope) ? `${generation}:${newProfileId ?? ""}` : undefined;
  const published = isPublished(state.acknowledged) ? state.acknowledged : null;
  const [photoAspects, setPhotoAspects] = useState<Record<string, number>>({});
  const [loadedKey, setLoadedKey] = useState<string>();
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string>();
  const [profileRequired, setProfileRequired] = useState(false);

  // The server has no wall for an account without a profile. Once a profile is created, on any screen or phone, the wall
  // is read again.
  const account = useSocialQuery(
    api.accounts.me,
    profileRequired && loadedKey === loadKey ? {} : "skip",
    `${generation}`,
  );
  const profileId = account.data?.profileId;
  if (profileId && profileId !== newProfileId) setNewProfileId(profileId);

  useEffect(() => {
    if (!loadKey) return;
    let active = true;
    void state.repository
      .refresh()
      .then(() => {
        if (active) {
          setError(undefined);
          setProfileRequired(false);
          void publishClaimedWall(state.repository);
        }
      })
      .catch((cause: unknown) => {
        if (!active) return;
        reportError(cause, "wall.load");
        const failure = loadFailure(cause, signedIn);
        setProfileRequired(failure.profileRequired);
        setError(failure.error);
      })
      .finally(() => {
        if (active) setLoadedKey(loadKey);
      });
    return () => {
      active = false;
    };
  }, [loadKey, signedIn, state.repository]);

  async function refresh() {
    const { layoutDraft, pending } = state.repository.getSnapshot();
    // The wall shows an unsaved change over any read, and its save error must stay until it is saved or discarded.
    if (layoutDraft || pending) return;
    const session = captureOwner();
    setError(undefined);
    setRefreshing(true);
    // No try/finally here: the React Compiler skips a hook that has one, and every read would redraw the whole wall.
    await state.repository
      .refresh()
      .then(() => {
        if (!session.isCurrent()) return;
        setProfileRequired(false);
        void publishClaimedWall(state.repository);
      })
      .catch((cause: unknown) => {
        if (!session.isCurrent()) return;
        reportError(cause, "wall.load");
        const failure = loadFailure(cause, signedIn);
        setProfileRequired(failure.profileRequired);
        setError(failure.error);
      });
    if (session.isCurrent()) setRefreshing(false);
  }

  const { acknowledged, layoutDraft } = state;
  // A wall saved on another screen arrives here too and settles a failed read. An unsaved change keeps its error.
  const [settled, setSettled] = useState(acknowledged);
  if (settled !== acknowledged) {
    setSettled(acknowledged);
    if (!layoutDraft) setError(undefined);
  }

  const draft: WallDraft | null = layoutDraft ?? acknowledged;
  const frameOf = useArtworkFrames(owner, draft?.items);

  const albumPhotos = useLiveQuery(selectAllArtworkPhotos(owner), [owner]);
  useReportError(albumPhotos.error, "wall.photos.load");
  const albumPhoto = (saveLocalId: string, photoLocalId?: string | null) =>
    photoLocalId
      ? albumPhotos.data.find(
          (row) => row.owner === owner && row.savedLocalId === saveLocalId && row.localId === photoLocalId,
        )
      : undefined;
  const wallPhotoPath = (saveLocalId: string, photoLocalId?: string) => {
    const work = works.find((row) => row.owner === owner && row.localId === saveLocalId);
    if (!photoLocalId) {
      // With no photo picked the crop stands in, unless its photo is a wall label or was deleted: visitors see the
      // catalog image instead.
      const source = albumPhoto(saveLocalId, work?.cropPhotoLocalId);
      const standsIn = !work?.cropPhotoLocalId || (source && source.kind !== "label");
      return standsIn ? work?.cropPath : undefined;
    }
    if (work?.cropPath && photoLocalId === work.cropPhotoLocalId) return work.cropPath;
    return albumPhoto(saveLocalId, photoLocalId)?.path;
  };
  /** The proportions the wall would draw with this photo picked, or none; unknown until the file is on this iPhone. */
  const measurePhoto = async (saveLocalId: string, photoLocalId?: string) => {
    const path = wallPhotoPath(saveLocalId, photoLocalId);
    return path ? measureAspect(path) : undefined;
  };
  const photoPaths = JSON.stringify(
    (draft?.items ?? []).flatMap((item) => {
      const path = wallPhotoPath(item.saveLocalId, item.photoLocalId);
      return path ? [path] : [];
    }),
  );
  useEffect(() => {
    let active = true;
    void Promise.all(
      [...new Set(JSON.parse(photoPaths) as string[])].map(async (path) => [path, await measureAspect(path)] as const),
    ).then((entries) => {
      if (active) setPhotoAspects(Object.fromEntries(entries));
    });
    return () => {
      active = false;
    };
  }, [photoPaths]);

  const pieces: WallPiece[] = (draft?.items ?? []).flatMap(({ placementId, photoLocalId, saveLocalId, layout }) => {
    const publishedItem = published?.items.find((item) => item.placementId === placementId);
    const work = works.find((item) => item.owner === owner && item.localId === saveLocalId);
    const snapshot = work;
    if (!publishedItem && !snapshot) return [];
    const path = wallPhotoPath(saveLocalId, photoLocalId);
    return [
      {
        localId: placementId,
        saveLocalId,
        photoLocalId,
        layout,
        artwork: publishedItem?.artwork ?? {
          title: snapshot!.title,
          artist: snapshot!.artist,
          date: snapshot!.date ?? undefined,
          medium: snapshot!.medium ?? undefined,
          media: {
            kind: "placeholder" as const,
            width: 1 as const,
            height: 1 as const,
          },
        },
        cropPath: path,
        cropAspectRatio: path ? photoAspects[path] : undefined,
      },
    ];
  });

  return {
    ...state,
    acknowledged: published,
    saving: state.pending || !!state.savingElsewhere,
    signedIn,
    loading: refreshing || (loadKey !== undefined && loadedKey !== loadKey),
    error,
    setError,
    profileRequired,
    refresh,
    draft,
    frameOf,
    measurePhoto,
    pieces,
  };
}
