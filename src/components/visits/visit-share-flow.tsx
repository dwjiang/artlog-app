import { Image } from "expo-image";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { createContext, use, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { useAnimatedRef } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Sortable from "react-native-sortables";

import { artworkGridGap, useArtworkGrid } from "@/components/collection/artwork-grid";
import { GalleryButton } from "@/components/collection/gallery-button";
import { SavedWorkImage } from "@/components/collection/saved-work-image";
import { MotionPressable } from "@/components/motion-pressable";
import { PhotoViewer } from "@/components/photo-viewer";
import { useKeyboardOffsetProps } from "@/components/safe-area-scroll";
import { CancelToolbar, CommitToolbar } from "@/components/sheet-controls";
import { ProfileForm } from "@/components/social/profile-form";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, NavigationTheme, PanelLayout, Spacing, TransparentHeader, Typography } from "@/constants/theme";
import { selectAllArtworkPhotos } from "@/db/repos/artwork-album";
import type { ArtworkPhoto } from "@/db/schema";
import { useLiveQuery } from "@/db/use-live-query";
import { useDiscardEditsGuard } from "@/hooks/use-discard-edits-guard";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { useReportError } from "@/hooks/use-report-error";
import { useOwnerGeneration } from "@/lib/account/owner-store";
import { signInRoute } from "@/lib/account/sign-in-context";
import { photoSourceExists, photoUnrecoverable } from "@/lib/files/photo-transfer-needed";
import { captureFileUri } from "@/lib/files/photos";
import { formatVisitDate } from "@/lib/journal/history";
import { useVisits } from "@/lib/journal/use-visits";
import type { VisitSummary } from "@/lib/journal/visit-summaries";
import { offerNotifications } from "@/lib/notifications/offer";
import { reportError } from "@/lib/observability";
import { useSocialQuery } from "@/lib/social/use-social-query";
import { useSocialSession } from "@/lib/social/use-social-session";
import { playErrorHaptic, playSuccessHaptic } from "@/lib/ui/haptics";
import { horizontalSafeAreaPadding } from "@/lib/ui/safe-area";
import { showToast } from "@/lib/ui/toast";
import { arrangeShareGrid, sharedOrder } from "@/lib/visits/share-order";
import { useVisitSharing } from "@/lib/visits/use-visit-sharing";
import type { ShareSelection } from "@/lib/visits/visit-sharing-transport";
import { useFramedPhotos } from "@/lib/wall/framed-crop";
import { useArtworkFrames } from "@/lib/wall/use-artwork-frames";
import type { VisitVisibility } from "@/shared/journal/contracts";
import { LIMITS } from "@/shared/journal/limits";
import type { WallFrame } from "@/shared/wall/frames";

import { api } from "../../../convex/_generated/api";
import { ArtBand, type BandArtwork } from "./art-band";
import { ShareArtworkTile } from "./share-artwork-tile";
import { CompanionPicker, ShareCompanionsRow, usePickedCompanions } from "./share-companions";
import { SharePhotoPicker } from "./share-photo-picker";
import { ShareStyleTray, type StyleTab } from "./share-style-tray";
import { useNoteEdited, VisitNotes, type VisitNotesHandle } from "./visit-notes";
import { VisitMessage, VisitPage, visitStyles as styles } from "./visit-ui";
import { VisitVisibilityPicker } from "./visit-visibility-picker";

type Sharing = ReturnType<typeof useVisitSharing>;
const ShareContext = createContext<{
  sharing: Sharing;
  visit: VisitSummary;
  /** Changes the draft, which lives only in this flow until it posts. */
  edit: Sharing["controller"]["edit"];
  /** Whether the draft holds the person's changes, so closing the flow asks before discarding them. */
  edited: boolean;
} | null>(null);
function useShareFlow() {
  const value = use(ShareContext);
  if (!value) throw new Error("Visit sharing requires a visit");
  return value;
}
/** What a draft would post, in a form that is equal again once a change is undone. */
function draftContent({ photoSelections = [], frames = [], ...draft }: ShareSelection) {
  return JSON.stringify([
    draft.audience,
    [draft.color, draft.pattern],
    !!draft.withoutReflection,
    [...draft.companionIds].sort(),
    draft.saveLocalIds.map((id) => [
      id,
      photoSelections.find((row) => row.saveLocalId === id)?.photoLocalIds,
      frames.find((row) => row.saveLocalId === id)?.frame,
    ]),
  ]);
}
const POSTED: Record<VisitVisibility, string> = {
  private: "Visit posted. Only you can see it.",
  friends: "Shared with friends.",
  public: "Shared with everyone.",
};

export function VisitShareLayout() {
  const { visitId } = useLocalSearchParams<{ visitId: string }>();
  const { owner, visits, loading, error } = useVisits();
  const visit = visits.find((row) => row.localId === visitId);
  if (!visit) {
    return (
      <VisitPage>
        <VisitMessage loading={loading} action="Done" onAction={() => router.dismiss()}>
          {loading
            ? "Loading visit…"
            : error
              ? "This visit could not load."
              : "This visit is unavailable for this account."}
        </VisitMessage>
      </VisitPage>
    );
  }
  if (!visit.owner.startsWith("account:")) {
    return <GuestVisitSignIn visitId={visit.localId} />;
  }
  return <ShareProvider key={`${owner}:${visitId}`} visit={visit} loading={loading} />;
}
function ShareProvider({ visit, loading }: { visit: VisitSummary; loading: boolean }) {
  const reduced = useReducedMotion();
  const { audience } = useLocalSearchParams<{ audience?: string }>();
  const sharing = useVisitSharing(
    visit.localId,
    visit.works.map((work) => work.localId),
    audience === "friends" ? audience : undefined,
  );
  const generation = useOwnerGeneration();
  const { controller, token, draft } = sharing;
  // A visit can arrive before its works. The initial draft needs the complete list for its photo selections.
  const waitingForWorks = !draft && loading;
  useEffect(() => {
    if (!waitingForWorks) void controller.load();
  }, [controller, token, generation, waitingForWorks]);
  // The draft as it stood before the person's first change.
  const [original, setOriginal] = useState<ShareSelection | null>(null);
  const edited = !!original && !!draft && draftContent(original) !== draftContent(draft);
  const edit: Sharing["controller"]["edit"] = (patch) => {
    const applied = controller.edit(patch);
    if (applied) setOriginal((current) => current ?? draft);
    return applied;
  };
  return (
    <ShareContext value={{ sharing, visit, edit, edited }}>
      <Stack
        screenOptions={{
          ...NavigationTheme,
          ...TransparentHeader,
          animation: reduced ? "fade" : "default",
          animationMatchesGesture: true,
        }}
      >
        <Stack.Screen name="index" options={{ title: "Share Visit" }} />
        <Stack.Screen name="photos" options={{ title: "Choose Photos" }} />
        <Stack.Screen name="companions" options={{ title: "Went With" }} />
      </Stack>
    </ShareContext>
  );
}
function ShareError({ sharing }: { sharing: Sharing }) {
  return sharing.error ? (
    <Text selectable accessibilityRole="alert" style={styles.error}>
      {sharing.error}
    </Text>
  ) : null;
}
function ShareDraftStatus({ showCancel = false }: { showCancel?: boolean }) {
  const { sharing, visit } = useShareFlow();
  const { audience } = useLocalSearchParams<{ audience?: string }>();
  // A direct link to a picker may have no Share Visit screen to go back to.
  useEffect(() => {
    if (sharing.profileRequired) {
      router.dismissTo({
        pathname: "/visit-share/[visitId]",
        params: { visitId: visit.localId, ...(audience === "friends" && { audience }) },
      });
    }
  }, [sharing.profileRequired, visit.localId, audience]);
  if (sharing.profileRequired) {
    return (
      <VisitPage>
        <VisitMessage loading>Opening profile setup…</VisitMessage>
      </VisitPage>
    );
  }
  const failed = !sharing.busy && !!sharing.error;
  return (
    <VisitPage>
      {showCancel && <CancelToolbar onPress={() => router.dismiss()} />}
      {sharing.acknowledged?.removed ? (
        <VisitMessage action="Back" onAction={() => router.back()}>
          Sharing is no longer open for this visit.
        </VisitMessage>
      ) : (
        <>
          <VisitMessage
            loading={!failed}
            action={failed ? "Try again" : undefined}
            onAction={() => void sharing.controller.load()}
          >
            {failed ? "Sharing could not load." : "Preparing sharing…"}
          </VisitMessage>
          {failed && <ShareError sharing={sharing} />}
        </>
      )}
    </VisitPage>
  );
}
function GuestVisitSignIn({ visitId }: { visitId: string }) {
  const { audience } = useLocalSearchParams<{ audience?: string }>();
  useEffect(() => {
    router.replace(signInRoute("visit", visitId, audience === "friends" ? audience : undefined));
  }, [visitId, audience]);
  return (
    <VisitPage>
      <VisitMessage loading>Opening sign-in…</VisitMessage>
    </VisitPage>
  );
}
async function publishVisit(
  notes: VisitNotesHandle | null,
  controller: Sharing["controller"],
  cropSaveLocalIds: string[],
) {
  if (!notes) return false;
  const reviewed = notes.text().trim();
  return (await notes.save()) && (await controller.publish(reviewed, cropSaveLocalIds)) === "published";
}
export function VisitShareScreen() {
  const { sharing, visit, edit, edited } = useShareFlow();
  const [creatingProfile, setCreatingProfile] = useState(false);
  const [layout, setLayout] = useState<string[]>([]);
  const [posting, setPosting] = useState(false);
  const [postError, setPostError] = useState<string>();
  const submitting = useRef(false);
  const notes = useRef<VisitNotesHandle>(null);
  const { columns, tileWidth } = useArtworkGrid();
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const keyboardOffset = useKeyboardOffsetProps(scrollInsets, (y) =>
    scrollRef.current?.scrollTo({ y, animated: true }),
  );
  const headerHeight = useHeaderHeight();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const [styling, setStyling] = useState<StyleTab>();
  const [framedId, setFramedId] = useState<string>();
  const [viewer, setViewer] = useState<{ saveId: string; photoId: string; open: boolean }>();
  const bandTop = useRef(0);
  const [aspects, setAspects] = useState<Record<string, number>>({});
  const { cropOf, markFailed } = useFramedPhotos();
  const photos = useLiveQuery(selectAllArtworkPhotos(visit.owner), [visit.owner]);
  const worksById = useMemo(() => new Map(visit.works.map((work) => [work.localId, work])), [visit.works]);
  const availablePhotos = useMemo(() => {
    const bySave = new Map<string, ArtworkPhoto[]>();
    for (const photo of photos.data) {
      if (photo.owner !== visit.owner || photo.visitLocalId !== visit.localId || photo.deletedAt !== null) continue;
      const work = worksById.get(photo.savedLocalId);
      if (!work || photoUnrecoverable(photo, work.cropStorageId)) continue;
      const album = bySave.get(work.localId);
      if (album) album.push(photo);
      else bySave.set(work.localId, [photo]);
    }
    return bySave;
  }, [photos.data, visit.owner, visit.localId, worksById]);
  useReportError(photos.error, "visit.share-photos.load");
  const { controller, draft, acknowledged } = sharing;
  const session = useSocialSession();
  const wall = useSocialQuery(
    api.walls.getMine,
    session.status === "ready" && visit.owner.startsWith("account:") && draft ? {} : "skip",
    session.key,
  );
  const frameOf = useArtworkFrames(visit.owner, wall.data?.scope === session.scope ? wall.data?.items : undefined);
  const companions = usePickedCompanions(session, draft?.companionIds ?? [], acknowledged?.companions ?? []);
  const { noteEdited, onDraftChange } = useNoteEdited(visit.reflection);
  const leave = useDiscardEditsGuard({ edited: edited || noteEdited, busy: posting });
  // The form stays until it reports the profile created: a background reload that settles first must not unmount it,
  // which would drop the typed fields or skip the photo upload.
  if (sharing.profileRequired || creatingProfile) {
    return creatingProfile ? (
      <ProfileForm
        introduction="Create a profile so people can recognize you. You choose what to share before you post."
        onCreated={() => {
          setCreatingProfile(false);
          void controller.load();
        }}
      />
    ) : (
      <VisitPage>
        <CancelToolbar onPress={() => router.dismiss()} />
        <Text style={styles.body}>Create a profile to publish this visit.</Text>
        <GalleryButton label="Create profile" variant="filled" onPress={() => setCreatingProfile(true)} />
      </VisitPage>
    );
  }
  if (!draft) return <ShareDraftStatus showCancel />;
  const selected = new Set(draft.saveLocalIds);
  const grid = arrangeShareGrid(
    layout,
    draft.saveLocalIds,
    visit.works.map((work) => work.localId),
  );
  const ranks = new Map(sharedOrder(grid, selected).map((id, rank) => [id, rank]));
  const visitPhotos = (saveLocalId: string) => availablePhotos.get(saveLocalId) ?? [];
  function sharedPhotos(saveLocalId: string) {
    const available = visitPhotos(saveLocalId);
    const selectedIds = draft!.photoSelections?.find((row) => row.saveLocalId === saveLocalId)?.photoLocalIds ?? [];
    return selectedIds.flatMap((localId) => available.find((row) => row.localId === localId) ?? []);
  }
  function arrange(next: string[], included: ReadonlySet<string>) {
    setLayout(next);
    edit({ saveLocalIds: sharedOrder(next, included).slice(0, LIMITS.selectedSaves) });
  }
  function toggleSelection(id: string) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else if (next.size < LIMITS.selectedSaves) next.add(id);
    else return;
    arrange(grid, next);
  }
  /** Swaps an included artwork with its shared neighbor, the accessible alternative to dragging. */
  function move(id: string, offset: -1 | 1) {
    const order = sharedOrder(grid, selected);
    const from = order.indexOf(id);
    const to = from + offset;
    if (from < 0 || to < 0 || to >= order.length) return;
    const next = [...grid];
    const [a, b] = [next.indexOf(order[from]), next.indexOf(order[to])];
    [next[a], next[b]] = [next[b], next[a]];
    arrange(next, selected);
  }
  // No try/finally here: the React Compiler skips a component that has one, and would leave the toolbar unmemoized.
  async function post() {
    if (submitting.current) return;
    submitting.current = true;
    setPosting(true);
    setPostError(undefined);
    const { audience } = draft!;
    const posted = await publishVisit(notes.current, controller, cropSaveLocalIds).catch((cause: unknown) => {
      reportError(cause, "visit.publish.visibility");
      setPostError("Your visit could not be posted. Your selection is kept. Try again.");
      return false;
    });
    if (posted) {
      playSuccessHaptic();
      // Home opens on the feed the post belongs to; feeds order posts by visit date, not by when they were posted.
      showToast(POSTED[audience]);
      leave(() => {
        router.dismissTo({
          pathname: "/",
          params: { feed: audience === "public" ? "global" : "friends", posted: String(Date.now()) },
        });
      });
      if (audience !== "private") offerNotifications();
    } else {
      playErrorHaptic();
    }
    submitting.current = false;
    setPosting(false);
  }
  function choosePhotos(saveId: string) {
    router.push({ pathname: "/visit-share/[visitId]/photos", params: { visitId: visit.localId, saveId } });
  }
  const viewed = viewer && selected.has(viewer.saveId) ? worksById.get(viewer.saveId) : undefined;
  const original = viewed && sharedPhotos(viewed.localId).find((photo) => photo.localId === viewer?.photoId);
  const pickedFrames = draft.frames ?? [];
  const band = [...ranks.keys()].flatMap((id): BandArtwork[] => {
    const work = worksById.get(id);
    if (!work) return [];
    const shared = sharedPhotos(id);
    const [lead] = shared;
    const crop = lead && cropOf(work, lead);
    const path = crop ?? lead?.path ?? null;
    function reviewOriginal() {
      if (photoSourceExists(lead.path, "album")) setViewer({ saveId: id, photoId: lead.localId, open: true });
      else choosePhotos(id);
    }
    return [
      {
        key: id,
        title: work.title,
        artist: work.artist,
        aspect: path ? aspects[path] : undefined,
        photoCount: shared.length,
        frame: crop ? (pickedFrames.find((row) => row.saveLocalId === id)?.frame ?? frameOf(work)) : undefined,
        onPress: crop && !sharing.busy ? reviewOriginal : undefined,
        renderImage: (size) => (
          <SavedWorkImage
            contain
            path={path}
            title={work.title}
            style={size}
            onError={crop ? () => markFailed(crop) : undefined}
            onLoad={(image) => {
              if (path) setAspects((known) => ({ ...known, [path]: image.width / image.height }));
            }}
          />
        ),
      },
    ];
  });
  const framed = band.filter((artwork) => artwork.frame);
  const cropSaveLocalIds = framed.map((artwork) => artwork.key);
  const framing = framed.find((artwork) => artwork.key === framedId) ?? framed[0];
  const choosingFrames = styling === "frames" && !!framing;
  function chooseFrame(frame: WallFrame) {
    const saveLocalId = framing.key;
    const current = frameOf(worksById.get(saveLocalId)!);
    const frames = pickedFrames.filter((row) => row.saveLocalId !== saveLocalId);
    if (frame !== current) {
      // A second pick replaces the draft choice, but still edits the frame seen at the first pick.
      const expectedFrame = pickedFrames.find((row) => row.saveLocalId === saveLocalId)?.expectedFrame ?? current;
      frames.push({ saveLocalId, expectedFrame, frame });
    }
    edit({ frames });
  }
  function framedPicture(id: string, frame: WallFrame) {
    const { title, artist, cropPath } = worksById.get(id)!;
    return {
      frame,
      artwork: { title, artist, media: { kind: "placeholder", width: 1, height: 1 } as const },
      cropPath,
      cropAspectRatio: cropPath ? aspects[cropPath] : undefined,
    };
  }
  /** Opens the wallpaper and frame pickers with the band scrolled up into view above it. */
  function openStyle() {
    setStyling("wallpaper");
    scrollRef.current?.scrollTo({ y: bandTop.current - headerHeight, animated: !reduced });
  }
  const postLabel = acknowledged?.status === "active" ? "Update" : "Post";
  const tile = (work: VisitSummary["works"][number]) => {
    const position = ranks.get(work.localId);
    const available = visitPhotos(work.localId);
    const chosen = sharedPhotos(work.localId);
    const preview = position === undefined ? available.find((photo) => photo.kind !== "label") : chosen[0];
    return (
      <ShareArtworkTile
        title={work.title}
        artist={work.artist}
        path={preview?.path ?? null}
        size={tileWidth}
        position={position}
        selectable={position !== undefined || selected.size < LIMITS.selectedSaves}
        photos={{ chosen: chosen.length, total: available.length }}
        disabled={sharing.busy}
        onToggle={() => toggleSelection(work.localId)}
        onChoosePhotos={() => choosePhotos(work.localId)}
        onMove={position === undefined ? undefined : (offset) => move(work.localId, offset)}
      />
    );
  };
  return (
    <GestureHandlerRootView style={share.page}>
      <CancelToolbar disabled={posting} onPress={() => router.dismiss()} />
      <CommitToolbar
        label={styling ? "Done" : postLabel}
        busyLabel="Posting"
        busy={posting}
        disabled={!styling && (sharing.busy || acknowledged?.removed)}
        onPress={() => {
          if (styling) setStyling(undefined);
          else void post();
        }}
      />
      <Animated.ScrollView
        ref={scrollRef}
        {...scrollInsets}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        {...keyboardOffset}
        contentContainerStyle={[share.content, horizontalSafeAreaPadding(share.content, insets)]}
      >
        <View style={share.header}>
          <View style={{ gap: 4 }}>
            <Text accessibilityRole="header" style={share.venue}>
              {visit.venueName}
            </Text>
            <Text style={styles.caption}>
              {formatVisitDate(visit.visitedOn)}
              {visit.location ? ` · ${visit.location}` : ""}
            </Text>
          </View>
          {postError && (
            <Text accessibilityRole="alert" style={styles.error}>
              {postError}
            </Text>
          )}
          <ShareError sharing={sharing} />
          {sharing.conflict && (
            <GalleryButton
              label="Refresh sharing status"
              disabled={sharing.busy}
              onPress={() => {
                void controller.load();
              }}
            />
          )}
          <View style={styles.card}>
            <VisitVisibilityPicker
              value={draft.audience}
              disabled={sharing.busy}
              onChange={(audience) => edit({ audience })}
              note={
                !acknowledged?.removed && cropSaveLocalIds.length > 0
                  ? "Your post includes the full photos. Tap a framed artwork below to see the original."
                  : undefined
              }
            />
            <ShareCompanionsRow
              people={companions}
              disabled={sharing.busy || !!acknowledged?.removed}
              onPress={() =>
                router.push({ pathname: "/visit-share/[visitId]/companions", params: { visitId: visit.localId } })
              }
            />
            <VisitNotes
              ref={notes}
              visit={{ ...visit, visibility: draft.audience, reflection: draft.reflection }}
              autoSave={false}
              editable={!posting && !sharing.busy}
              sharing={{
                included: !draft.withoutReflection,
                onChange: (included) => edit({ withoutReflection: !included }),
              }}
              companionIds={draft?.companionIds}
              onDraftChange={onDraftChange}
            />
          </View>
          {acknowledged?.removed ? (
            <Text style={styles.error}>This share is no longer available.</Text>
          ) : (
            <View style={share.artworksLabel}>
              <Text accessibilityRole="header" style={styles.heading}>
                Artworks
              </Text>
              <Text style={styles.caption}>
                {visit.works.length === 0
                  ? "You can share a visit with no artworks."
                  : `${selected.size} of ${visit.works.length} · drag to reorder`}
              </Text>
            </View>
          )}
        </View>
        {!acknowledged?.removed && band.length > 0 && (
          <View style={share.band} onLayout={(event) => (bandTop.current = event.nativeEvent.layout.y)}>
            <ArtBand
              inset={GUTTER}
              wallpaper={draft}
              artworks={
                choosingFrames
                  ? band.map((artwork) => ({
                      ...artwork,
                      selected: artwork.frame && artwork.key === framing.key,
                      onPress: artwork.frame && (() => setFramedId(artwork.key)),
                    }))
                  : band
              }
              accessory={
                !styling && (
                  <MotionPressable
                    accessibilityRole="button"
                    accessibilityLabel="Style post"
                    disabled={sharing.busy}
                    hitSlop={6}
                    onPress={openStyle}
                    style={share.style}
                  >
                    <Image source="sf:paintpalette" tintColor={Gallery.ink} style={{ width: 16, height: 16 }} />
                    <Text style={share.styleLabel}>Style</Text>
                  </MotionPressable>
                )
              }
            />
          </View>
        )}
        {!acknowledged?.removed && (
          <Sortable.Grid
            data={grid.flatMap((id) => worksById.get(id) ?? [])}
            keyExtractor={(work) => work.localId}
            columns={columns}
            rowGap={ROW_GAP}
            columnGap={artworkGridGap}
            scrollableRef={scrollRef}
            sortEnabled={!sharing.busy}
            hapticsEnabled
            itemEntering={null}
            itemExiting={null}
            onDragEnd={({ data }) =>
              arrange(
                data.map((work) => work.localId),
                selected,
              )
            }
            renderItem={({ item }) => tile(item)}
          />
        )}
      </Animated.ScrollView>
      {viewed && original?.path && (
        <PhotoViewer
          visible={!!viewer?.open}
          uri={captureFileUri(original.path)}
          label={`Original photo of ${viewed.title}`}
          onClose={() => setViewer((current) => current && { ...current, open: false })}
        />
      )}
      {styling && (
        <ShareStyleTray
          tab={styling}
          onTabChange={setStyling}
          wallpaper={{ color: draft.color, pattern: draft.pattern }}
          onWallpaperChange={({ color, pattern }) => edit({ color, pattern })}
          artwork={framing?.frame && framedPicture(framing.key, framing.frame)}
          onFrameChange={chooseFrame}
        />
      )}
    </GestureHandlerRootView>
  );
}
const scrollInsets = { contentInsetAdjustmentBehavior: "automatic", automaticallyAdjustKeyboardInsets: true } as const;
const GUTTER = PanelLayout.paddingHorizontal;
const ROW_GAP = 22;
export function VisitSharePhotosScreen() {
  const { sharing, visit, edit } = useShareFlow();
  const { saveId } = useLocalSearchParams<{ saveId: string }>();
  const { draft } = sharing;
  if (!draft || sharing.profileRequired || sharing.acknowledged?.removed) return <ShareDraftStatus />;
  const work = visit.works.find((row) => row.localId === saveId);
  if (!work) {
    return (
      <VisitPage>
        <VisitMessage action="Back" onAction={() => router.back()}>
          This artwork is no longer part of this visit.
        </VisitMessage>
      </VisitPage>
    );
  }
  return (
    <SharePhotoPicker
      work={work}
      visitId={visit.localId}
      disabled={sharing.busy}
      selected={draft.photoSelections?.find((row) => row.saveLocalId === work.localId)?.photoLocalIds ?? []}
      onChange={(ids) => {
        edit({
          photoSelections: [
            ...(draft.photoSelections ?? []).filter((row) => row.saveLocalId !== work.localId),
            ...(ids.length > 0 ? [{ saveLocalId: work.localId, photoLocalIds: ids }] : []),
          ],
        });
      }}
    />
  );
}

export function VisitShareCompanionsScreen() {
  const { sharing, edit } = useShareFlow();
  const { draft } = sharing;
  if (!draft || sharing.profileRequired || sharing.acknowledged?.removed) return <ShareDraftStatus />;
  return (
    <CompanionPicker
      selected={draft.companionIds}
      disabled={sharing.busy}
      onChange={(companionIds) => edit({ companionIds })}
    />
  );
}

const share = StyleSheet.create({
  page: { flex: 1, backgroundColor: Gallery.groupedBackground },
  content: { paddingHorizontal: GUTTER, paddingTop: 12, paddingBottom: 40 },
  header: { gap: PanelLayout.gap, paddingBottom: Spacing.compact },
  venue: { ...Typography.display, color: Gallery.ink },
  artworksLabel: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "baseline",
    gap: 8,
  },
  band: { marginBottom: Spacing.compact, overflow: "hidden" },
  style: {
    position: "absolute",
    top: Spacing.compact,
    right: Spacing.compact,
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 13,
    borderRadius: 18,
    backgroundColor: Gallery.paper,
    boxShadow: "0 3px 12px rgba(0,0,0,0.14)",
  },
  styleLabel: { fontSize: 14, lineHeight: 18, fontWeight: "600", color: Gallery.ink },
});
