import { randomUUID } from "expo-crypto";
import { useRouter } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useRef, useState, type ReactElement, type Ref } from "react";
import { ScrollView, StyleSheet, View, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { useAnimatedRef } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { WallSkeleton } from "@/components/loading-skeleton";
import { usePaneRoom, type PaneRoom } from "@/components/pane-scroll";
import { usePullToRefresh } from "@/components/pull-to-refresh";
import { useHideTabBar } from "@/components/tab-bar-visibility";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, PinnedFooterBorder } from "@/constants/theme";
import { firstWallPhotoId } from "@/db/repos/artwork-album";
import type { SavedWork } from "@/db/schema";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { captureOwner, useLocalOwner } from "@/lib/account/owner-store";
import { isRemovalPending } from "@/lib/collection/pending-removals";
import { failureDetails } from "@/lib/failure-step";
import { reportError } from "@/lib/observability";
import { useHorizontalSafeAreaPadding } from "@/lib/ui/safe-area";
import { useLiftToasts } from "@/lib/ui/toast";
import { canHangArtwork, type LibraryVisit } from "@/lib/wall/artwork-library";
import { useCollectionWall } from "@/lib/wall/use-collection-wall";
import { useWallFocusRefresh } from "@/lib/wall/use-wall-focus-refresh";
import {
  isLightWall,
  layerByOrder,
  nextWallLayout,
  removeWallPiece,
  type WallDraft,
  type Wallpaper,
} from "@/lib/wall/wall-layout";
import { wallSaveError } from "@/lib/wall/wall-save-error";
import { LIMITS } from "@/shared/journal/limits";
import { arrangeWall, type WallArrangement, type WallPiece } from "@/shared/wall/arrangement";
import { DEFAULT_WALL_COLOR } from "@/shared/wall/defaults";
import { savedFrame } from "@/shared/wall/starting-frame";

import { WallBackdrop } from "./collection-tabs";
import { CollectionWallEmpty } from "./collection-wall-empty";
import { GalleryButton } from "./gallery-button";
import { WallArtworkPicker } from "./wall-artwork-picker";
import { WallEditorPalette } from "./wall-editor-palette";
import { WallGallery } from "./wall-gallery";
import { WallProfileSheet } from "./wall-profile-sheet";
import { WallTopEdge, useWallScrollEdge } from "./wall-scroll-edge";
import { WallArtworkSheet } from "./wall-sheets";
import { WallToolbar } from "./wall-toolbar";
import { wallpaperInk } from "./wallpaper";
import { WallpaperEditor } from "./wallpaper-editor";

// Each return to the tab re-reads the wall; a re-read that settles within this delay shows no spinner, so the toolbar
// holds still.
const REFRESH_INDICATOR_DELAY_MS = 500;

// A summary (viewing) and an edit selection are kept apart, so neither carries into the other mode.
type WallFocus = { kind: "summary"; pieceId: string } | { kind: "selected"; pieceId: string; frameSheet: boolean };

type CollectionWallProps = {
  works: SavedWork[];
  visits?: LibraryVisit[];
  collectionLoading?: boolean;
  collectionError?: string;
  onCollectionRetry?: () => void;
  hiddenIds?: string[];
  onEditingChange?: (editing: boolean) => void;
  header?: ReactElement;
  controls?: (wallpaper: Wallpaper) => ReactElement;
  paneRef?: Ref<PaneRoom>;
  /** Whether this pane is on screen; only then may a dark wall turn the status bar light. */
  shown?: boolean;
};

export function CollectionWall({ works, ...props }: CollectionWallProps) {
  const wall = useCollectionWall(works);
  const owner = useLocalOwner();
  return <CollectionWallContent key={owner} works={works} {...props} wall={wall} />;
}

export function CollectionWallContent({
  works,
  visits,
  collectionLoading,
  collectionError,
  onCollectionRetry,
  hiddenIds = [],
  onEditingChange,
  wall,
  header,
  controls,
  paneRef,
  shown = true,
}: CollectionWallProps & { wall: ReturnType<typeof useCollectionWall> }) {
  // Taken off the wall, so the handlers calling it stay the same while a read changes the rest.
  const { setError, measurePhoto } = wall;
  const router = useRouter();
  const owner = useLocalOwner();
  const insets = useSafeAreaInsets();
  const sides = useHorizontalSafeAreaPadding();
  const editBarPadding = useHorizontalSafeAreaPadding(styles.toolbar);
  const errorPadding = useHorizontalSafeAreaPadding(styles.error);
  const [editing, setEditing] = useState(false);
  const [wallWidth, setWallWidth] = useState(0);
  // Artworks hang beside side bars (the iPhone Duo's rail, the camera housing in landscape), not under them.
  const width = wallWidth && wallWidth - insets.left - insets.right;
  useHideTabBar(editing);
  const [canvasTop, setCanvasTop] = useState(0);
  const [paletteHeight, setPaletteHeight] = useState(0);
  const paletteBottom = Math.max(insets.bottom, 12);
  const [trayHeight, setTrayHeight] = useState(0);
  const [profile, setProfile] = useState(false);
  // Wallpaper remains a preview until Done; artwork edits save as they happen.
  const [wallpaperPreview, setWallpaperPreview] = useState<Wallpaper>();
  const [adding, setAdding] = useState(false);
  const addingRef = useRef(false);
  const [picker, setPicker] = useState<string[]>();
  const [focus, setFocus] = useState<WallFocus>();
  const scroll = useAnimatedRef<Animated.ScrollView>();
  const scrollGesture = useMemo(() => Gesture.Native(), []);
  const wallTop = useRef(0);
  const revealId = useRef<string | undefined>(undefined);
  const hidden = useMemo(() => new Set(hiddenIds), [hiddenIds]);
  // Memoized by hand: the React Compiler would also tie it to the selection, which searches it below.
  const pieces = useMemo(
    () => wall.pieces.filter((piece) => !hidden.has(piece.saveLocalId ?? piece.localId)),
    [wall.pieces, hidden],
  );
  const selectedId = focus?.kind === "selected" ? focus.pieceId : undefined;
  const selected = pieces.find((piece) => piece.localId === selectedId);
  const sheetPiece =
    focus && (focus.kind === "summary" || focus.frameSheet)
      ? pieces.find((piece) => piece.localId === focus.pieceId)
      : undefined;
  // Closing the frame sheet keeps its piece selected; closing a summary leaves nothing picked.
  const closeSheet = () =>
    setFocus((current) => (current?.kind === "selected" ? { ...current, frameSheet: false } : undefined));
  const wallpaper = wallpaperPreview ?? {
    color: wall.draft?.color ?? DEFAULT_WALL_COLOR,
    pattern: wall.draft?.pattern,
  };
  const { color } = wallpaper;
  const count = wall.draft?.items.filter((item) => !hidden.has(item.saveLocalId)).length ?? 0;
  // A pending removal keeps its spot until it can no longer be undone.
  const keepsPlacement = (localId: string) => !hidden.has(localId) || isRemovalPending({ owner, localId });
  const takenSpots = wall.draft?.items.filter((item) => keepsPlacement(item.saveLocalId)).length ?? 0;
  const opening = wall.loading && !wall.draft && !wall.error;
  const blank = !wall.draft?.items.length && !editing && !opening && !wall.error;
  const room = usePaneRoom(scroll, { handle: paneRef, empty: blank });
  const wallInk = wallpaperInk(color);
  const joined = !!controls && !editing;
  const loadRequired = !wall.draft && !wall.profileRequired;
  const { edge, darkTop } = useWallScrollEdge(scroll, color, !isLightWall(color));
  const focused = useIsFocused();
  // The picker covers the whole window, so a page opened from a link closes it. It must not reopen by itself on the
  // return: UIKit drops a modal presented over a sheet that is about to close, and Add would then do nothing.
  if (picker && !(shown && focused)) setPicker(undefined);
  const toolsHeight = wallpaperPreview ? trayHeight : paletteHeight && paletteBottom + paletteHeight;
  useLiftToasts(toolsHeight, editing && focused);
  const pull = usePullToRefresh({ enabled: wall.signedIn && !editing, onRefresh: () => wall.refresh() });
  const available = works.filter((item) => item.owner === owner && !hidden.has(item.localId));
  const hasSavedArt = available.length > 0;
  const failedSave = !!wall.layoutDraft && !!wall.error;
  const busy = wall.pending || failedSave || adding;
  // A save from another screen holds edits too, since one based on the wall it replaces would conflict.
  const blocked = busy || wall.saving;
  const refreshing = wall.loading && !!wall.draft && !wall.error && !pull.refreshing;
  const slowRefresh = useDebouncedValue(refreshing, REFRESH_INDICATOR_DELAY_MS, false);
  useEffect(() => {
    const piece = pieces.find((item) => item.localId === revealId.current);
    if (!piece || !width) return;
    const frame = requestAnimationFrame(() => {
      scroll.current?.scrollTo({
        y: Math.max(0, wallTop.current + piece.layout.y * width - 24),
        animated: false,
      });
      revealId.current = undefined;
    });
    return () => cancelAnimationFrame(frame);
  }, [pieces, width, editing, scroll]);
  useWallFocusRefresh(wall, editing);

  // Loading and loaded walls can share the same bounds, so the first layout may be the only one.
  function onWallLayout({ nativeEvent: { layout } }: LayoutChangeEvent) {
    setWallWidth(layout.width);
    wallTop.current = layout.y;
    edge.wallTop.set(layout.y);
    setCanvasTop(layout.y);
  }

  function changeEditing(value: boolean) {
    setEditing(value);
    onEditingChange?.(value);
  }
  function edit() {
    if (!wall.draft) return;
    changeEditing(true);
    if (!failedSave) {
      setError(undefined);
    }
  }
  function discard() {
    wall.repository.discardDrafts();
    setError(undefined);
    setFocus(undefined);
  }
  async function publish() {
    const snapshot = wall.repository.getSnapshot();
    if (snapshot.pending || !snapshot.layoutDraft) return;
    const session = captureOwner();
    setError(undefined);
    try {
      // Reassign layers by order so pieces added during a pending removal cannot share a visible piece's layer.
      wall.repository.setLayoutDraft({
        ...snapshot.layoutDraft,
        items: layerByOrder(snapshot.layoutDraft.items.filter((item) => keepsPlacement(item.saveLocalId))),
      });
      await wall.repository.publishLayout();
    } catch (cause) {
      if (!session.isCurrent() || !wall.repository.getSnapshot().layoutDraft) {
        return;
      }
      reportError(cause, "wall.layout.publish", { data: failureDetails(cause) });
      closeSheet();
      setError(
        wallSaveError(
          cause,
          "Your wall change was not saved. Check your connection, then retry or discard this change.",
        ),
      );
    }
  }
  function commit(draft: WallDraft) {
    if (blocked || wall.repository.getSnapshot().pending || !wall.repository.getSnapshot().acknowledged) {
      return false;
    }
    wall.repository.setLayoutDraft(draft);
    void publish();
    return true;
  }
  function arrange(layouts: WallArrangement) {
    if (!wall.draft || blocked) return false;
    const changed = wall.draft.items.some(({ placementId, layout }) => {
      const next = layouts[placementId];
      return (
        next
        && (next.x !== layout.x || next.y !== layout.y || next.width !== layout.width || next.frame !== layout.frame)
      );
    });
    return (
      changed
      && commit({
        ...wall.draft,
        items: wall.draft.items.map((item) =>
          layouts[item.placementId] ? { ...item, layout: layouts[item.placementId] } : item,
        ),
      })
    );
  }
  function remove(id: string) {
    if (!wall.draft || blocked) return;
    commit(removeWallPiece(wall.draft, id));
    setFocus(undefined);
  }
  function openPicker() {
    setPicker([]);
  }
  // No try/finally here: the React Compiler skips a component that has one, and every render would redraw the whole wall.
  async function addSelection() {
    if (!wall.draft || !picker?.length || blocked || addingRef.current) return;
    addingRef.current = true;
    setAdding(true);
    await hangWorks(wall.draft, picker).catch((cause: unknown) => {
      reportError(cause, "wall.artworks.add");
      setError("Artworks could not be added. Try again.");
      setPicker(undefined);
    });
    addingRef.current = false;
    setAdding(false);
  }
  async function hangWorks(draft: WallDraft, saveLocalIds: string[]) {
    const session = captureOwner();
    const choices = available.filter(
      (work) => saveLocalIds.includes(work.localId) && canHangArtwork(work, wall.signedIn),
    );
    const aspects = await Promise.all(choices.map(({ localId }) => measurePhoto(localId, firstWallPhotoId(localId))));
    if (!session.isCurrent()) return;
    const nextPieces = wall.pieces.filter((piece) => keepsPlacement(piece.saveLocalId ?? piece.localId));
    const items = draft.items.filter((item) => keepsPlacement(item.saveLocalId));
    let firstPlacement: string | undefined;
    for (const [index, selection] of choices.entries()) {
      const { localId } = selection;
      if (!selection || items.some((item) => item.saveLocalId === localId) || items.length >= LIMITS.wallItems) {
        continue;
      }
      const placementId = randomUUID();
      firstPlacement = firstPlacement ?? placementId;
      const layout = nextWallLayout(nextPieces, savedFrame(selection), width || undefined);
      items.push({ placementId, saveLocalId: localId, photoLocalId: firstWallPhotoId(localId), layout });
      nextPieces.push({
        localId: placementId,
        saveLocalId: localId,
        layout,
        cropAspectRatio: aspects[index],
        artwork: {
          title: selection.title,
          artist: selection.artist,
          media: { kind: "placeholder", width: 1, height: 1 },
        },
      });
    }
    // A refused save keeps the picker and its choices rather than selecting a placement that was never added.
    if (!commit({ ...draft, items })) return;
    revealId.current = firstPlacement;
    setFocus(firstPlacement ? { kind: "selected", pieceId: firstPlacement, frameSheet: false } : undefined);
    setPicker(undefined);
    changeEditing(true);
  }

  function applyWallpaper() {
    if (wall.draft && wallpaperPreview) {
      const { color: nextColor, pattern } = wallpaperPreview;
      if (nextColor !== wall.draft.color || pattern !== wall.draft.pattern) {
        commit({ ...wall.draft, color: nextColor, pattern });
      }
    }
    setWallpaperPreview(undefined);
  }

  function select(piece: WallPiece) {
    if (editing && !wallpaperPreview) {
      setFocus({ kind: "selected", pieceId: piece.localId, frameSheet: false });
    } else if (!editing && works.some((work) => work.localId === piece.saveLocalId)) {
      router.push({
        pathname: "/saved/[savedId]",
        params: {
          savedId: piece.saveLocalId!,
          photoId: piece.photoLocalId,
        },
      });
    } else if (!editing) {
      setFocus({ kind: "summary", pieceId: piece.localId });
    }
  }

  function finishEditing() {
    changeEditing(false);
    setFocus(undefined);
  }

  const toolbar = (
    <View style={sides}>
      <WallToolbar
        works={available}
        onEdit={wall.draft ? edit : undefined}
        onAllArtworks={() => router.push("/all-artworks")}
        disabled={busy}
        refreshing={refreshing && slowRefresh}
        saving={wall.savingElsewhere}
      />
    </View>
  );

  const failure = wall.error && (
    <View style={[styles.error, errorPadding]}>
      <Text accessibilityRole="alert" style={styles.caption}>
        {wall.error}
      </Text>
      {failedSave ? (
        <View style={styles.trayHeading}>
          <GalleryButton
            label="Retry saving"
            disabled={wall.saving}
            onPress={() => {
              void publish();
            }}
          />
          <GalleryButton label="Discard unsaved change" disabled={wall.saving} onPress={discard} />
        </View>
      ) : (
        <GalleryButton
          label="Try again"
          onPress={() => {
            void wall.refresh();
          }}
        />
      )}
    </View>
  );

  return (
    <GestureHandlerRootView style={[styles.root, editing && { backgroundColor: Gallery.paper }]}>
      {shown && focused && !opening && !editing && darkTop && <StatusBar style="light" />}
      {editing && (
        <View style={[styles.toolbar, editBarPadding, { backgroundColor: Gallery.paper }]}>
          <Text variant="section" accessibilityRole="header">
            Edit Wall
          </Text>
          <GalleryButton
            label="Done"
            variant="filled"
            size="compact"
            busy={wall.saving}
            disabled={blocked}
            onPress={wallpaperPreview ? applyWallpaper : finishEditing}
          />
        </View>
      )}
      {/* The edit that failed may be far down the wall, and the tools wait for its Retry or Discard. */}
      {editing && failure && (
        // Large text can outgrow the screen, so the message scrolls on its own then.
        <ScrollView alwaysBounceVertical={false} style={{ flexGrow: 0 }}>
          {failure}
        </ScrollView>
      )}
      <GestureDetector gesture={scrollGesture}>
        <Animated.ScrollView
          ref={scroll}
          // The room under the message, so its buttons scroll clear of the palette at the largest text sizes.
          style={{ flex: 1, minHeight: editing && failure && !wallpaperPreview ? toolsHeight : 0 }}
          contentInsetAdjustmentBehavior="automatic"
          // Grown to the screen, the content plus the tab bar inset overflows, so a blank wall keeps its own height.
          contentContainerStyle={{ flexGrow: blank ? 0 : 1, minHeight: editing ? undefined : room.minHeight }}
          bounces={!blank || !!pull.refreshControl}
          scrollEnabled={!wall.pending && !opening}
          onLayout={room.onLayout}
          onScroll={room.onScroll}
          refreshControl={pull.refreshControl}
        >
          {!editing && header && <View style={sides}>{header}</View>}
          {collectionError && (
            <View style={[styles.error, errorPadding]}>
              <Text accessibilityRole="alert" style={styles.caption}>
                {collectionError}
              </Text>
              {onCollectionRetry && <GalleryButton label="Try again" disabled={busy} onPress={onCollectionRetry} />}
            </View>
          )}
          {!editing && failure}
          {joined && (
            <View style={[sides, { zIndex: 1 }]} onLayout={room.onPinnedLayout}>
              {controls(wallpaper)}
            </View>
          )}
          {opening || blank ? (
            <View style={{ flexGrow: 1 }} onLayout={onWallLayout}>
              {/* Cover the screen below short content without growing the scrollable area. */}
              <WallBackdrop
                wallpaper={wallpaper}
                minHeight={room.viewport}
                bottomInset={insets.bottom}
                joined={joined}
              />
              {toolbar}
              {opening ? (
                <WallSkeleton label="Opening your wall…" />
              ) : (
                <View style={sides}>
                  <CollectionWallEmpty
                    hasSavedArt={hasSavedArt}
                    signedIn={wall.signedIn}
                    loadRequired={loadRequired}
                    disabled={blocked}
                    wallpaper={wallpaper}
                    onPress={() => {
                      if (loadRequired) void wall.refresh();
                      else if (!hasSavedArt) router.navigate("/scan");
                      // The wall is public, so its profile is created only once there is art to hang.
                      else if (wall.profileRequired) setProfile(true);
                      else openPicker();
                    }}
                  />
                </View>
              )}
            </View>
          ) : (
            <View accessibilityLabel="Collection wall" style={{ flexGrow: 1 }} onLayout={onWallLayout}>
              {width === 0 && (
                <>
                  <WallBackdrop wallpaper={wallpaper} joined={joined} />
                  {!editing && toolbar}
                </>
              )}
              {width > 0 && (
                <WallGallery
                  pieces={pieces}
                  wallpaper={wallpaper}
                  width={width}
                  minHeight={Math.max(280, room.viewport + (editing ? 0 : room.pinned) - canvasTop)}
                  bottomInset={editing && !wallpaperPreview ? paletteHeight + insets.bottom : 0}
                  backgroundBottomInset={insets.bottom}
                  joined={joined}
                  editing={editing && !wallpaperPreview}
                  locked={blocked}
                  scrollGesture={scrollGesture}
                  header={!editing && toolbar}
                  selectedId={selectedId}
                  onDeselect={() => setFocus(undefined)}
                  onArrange={arrange}
                  onSelect={select}
                >
                  {!count && wall.draft && (
                    <View style={styles.empty}>
                      <Text variant="display" style={[styles.emptyTitle, { color: wallInk }]}>
                        No artworks on your wall yet.
                      </Text>
                      <Text style={[styles.emptyCaption, { color: wallInk }]}>
                        {editing ? "Tap Add to hang your first artwork." : "Choose from your saved artworks."}
                      </Text>
                      {!editing && (
                        <GalleryButton
                          label="Add artworks"
                          variant="filled"
                          inverse={!isLightWall(color)}
                          onPress={edit}
                        />
                      )}
                    </View>
                  )}
                </WallGallery>
              )}
            </View>
          )}
          {!opening && !blank && (
            <View pointerEvents="none" style={[styles.bottomOverscroll, { backgroundColor: color }]} />
          )}
        </Animated.ScrollView>
      </GestureDetector>
      {!opening && !editing && <WallTopEdge edge={edge} height={insets.top} />}
      {editing
        && (wallpaperPreview ? (
          <View style={styles.tray} onLayout={(event) => setTrayHeight(event.nativeEvent.layout.height)}>
            <WallpaperEditor value={wallpaperPreview} onChange={setWallpaperPreview} />
          </View>
        ) : (
          <View
            pointerEvents="box-none"
            accessibilityElementsHidden={!!sheetPiece || !!picker}
            onLayout={(event) => setPaletteHeight(event.nativeEvent.layout.height)}
            style={[styles.palette, { right: insets.right + 16, bottom: paletteBottom }]}
          >
            <WallEditorPalette
              selected={selected}
              disabled={blocked}
              onAdd={openPicker}
              onWallpaper={() => setWallpaperPreview(wallpaper)}
              onFrame={() => selected && setFocus({ kind: "selected", pieceId: selected.localId, frameSheet: true })}
              onRemove={() => selected && remove(selected.localId)}
            />
          </View>
        ))}
      {picker && (
        <WallArtworkPicker
          works={available}
          visits={visits}
          pieces={pieces}
          selectedIds={picker}
          count={takenSpots}
          signedIn={wall.signedIn}
          disabled={blocked}
          loading={collectionLoading}
          error={collectionError}
          onRetry={onCollectionRetry}
          onChange={setPicker}
          onDismiss={() => setPicker(undefined)}
          onAdd={() => {
            void addSelection();
          }}
        />
      )}
      {sheetPiece && (
        <WallArtworkSheet
          piece={sheetPiece}
          editing={editing}
          disabled={blocked}
          wallpaper={wallpaper}
          onDismiss={closeSheet}
          onChange={(layout) => arrange(arrangeWall(pieces, { [sheetPiece.localId]: layout }, width))}
        />
      )}
      {profile && (
        <WallProfileSheet
          onDismiss={() => setProfile(false)}
          onCreated={() => {
            setProfile(false);
            void wall.refresh();
          }}
        />
      )}
    </GestureHandlerRootView>
  );
}
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Gallery.groupedBackground },
  bottomOverscroll: {
    position: "absolute",
    left: 0,
    right: 0,
    top: "100%",
    height: 1000,
  },
  toolbar: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 20,
    minHeight: 52,
  },
  caption: { fontSize: 13, lineHeight: 18, color: Gallery.muted },
  error: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    backgroundColor: Gallery.fill,
  },
  empty: {
    minHeight: 440,
    padding: 32,
    alignItems: "center",
    justifyContent: "center",
    gap: 20,
  },
  emptyTitle: { textAlign: "center" },
  emptyCaption: {
    fontSize: 14,
    lineHeight: 21,
    textAlign: "center",
    maxWidth: 280,
    opacity: 0.85,
  },
  palette: { position: "absolute" },
  tray: {
    backgroundColor: Gallery.groupedBackground,
    ...PinnedFooterBorder,
  },
  trayHeading: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    paddingHorizontal: 12,
  },
});
