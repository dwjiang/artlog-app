import { setStringAsync } from "expo-clipboard";
import { useNetworkState } from "expo-network";
import { router, Stack, useFocusEffect, useLocalSearchParams, useNavigation } from "expo-router";
import { useCallback, useDeferredValue, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { Alert, StyleSheet, View, useWindowDimensions } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { WorkLink } from "@/components/collection/work-link";
import { EmptyActions, EmptyState, EmptySymbol, SearchEmptyState } from "@/components/empty-state";
import { ThemedText as Text } from "@/components/themed-text";
import { ToastPill } from "@/components/toast-pill";
import { Gallery, PanelLayout, Spacing } from "@/constants/theme";
import { selectAllArtworkPhotos } from "@/db/repos/artwork-album";
import { patchVisit } from "@/db/repos/visits";
import { useLiveQuery } from "@/db/use-live-query";
import { useDiscardEditsGuard } from "@/hooks/use-discard-edits-guard";
import { useKeyboardReveal } from "@/hooks/use-keyboard-reveal";
import { useReportError } from "@/hooks/use-report-error";
import { captureOwner, useOwnerGeneration } from "@/lib/account/owner-store";
import { cropSyncing } from "@/lib/account/photo-sync";
import { signInRoute } from "@/lib/account/sign-in-context";
import { matchesSearch } from "@/lib/journal/query";
import { useVisits } from "@/lib/journal/use-visits";
import { isWiderAudience } from "@/lib/journal/visibility-reach";
import { markVisitSeen } from "@/lib/journal/visit-seen";
import type { VisitSummary } from "@/lib/journal/visit-summaries";
import { saveVisitVisibility } from "@/lib/journal/visit-visibility";
import { isOffline } from "@/lib/network-state";
import { reportError } from "@/lib/observability";
import { useAnnouncement } from "@/lib/ui/announce";
import { gridColumns } from "@/lib/ui/grid-columns";
import { playErrorHaptic, playSuccessHaptic } from "@/lib/ui/haptics";
import { useHorizontalSafeAreaPadding, useSafeAreaWidth } from "@/lib/ui/safe-area";
import { retryAction, showErrorToast, showToast } from "@/lib/ui/toast";
import { useVenue } from "@/lib/venue/use-venue";
import { useVisitDetailDiagnostics } from "@/lib/visits/use-visit-detail-diagnostics";
import { useVisitSharing } from "@/lib/visits/use-visit-sharing";
import type { VisitVisibility } from "@/shared/journal/contracts";
import { normalizeSearch } from "@/shared/journal/limits";

import { VisitActionBar } from "./visit-action-bar";
import { VisitDetailsFields } from "./visit-details-fields";
import { VisitGalleryArtwork, VisitGallerySearch } from "./visit-gallery";
import { useNoteEdited, VisitNotes, type VisitNotesHandle } from "./visit-notes";
import { VisitMessage, VisitPage, visitStyles as styles } from "./visit-ui";

// Showing a published visit to more people asks first; narrowing who sees it does not.
const CONFIRM_WIDER: Record<"friends" | "public", { title: string; message: string; action: string }> = {
  friends: {
    title: "Share this visit with friends?",
    message: "Your friends will be able to see its shared version.",
    action: "Share with Friends",
  },
  public: {
    title: "Make this visit public?",
    message: "Anyone will be able to see its shared version, including people without an account.",
    action: "Make Public",
  },
};

// Two rows in portrait. An iPhone shows about one under the visit's details.
const OPENING_TILES = 4;

const SHARE_CHECK_FAILED = "Couldn’t check the shared version.";

/** Save & end, discard or delete, and opening sharing or sign-in once the note saved; one runs at a time. */
type VisitAction = "saving" | "discarding" | "opening";

export function VisitDetailScreen() {
  const { visitId, endVisit } = useLocalSearchParams<{
    visitId: string;
    endVisit?: string;
  }>();
  const { owner, visits, loading, error } = useVisits();
  const visit = visits.find((row) => row.localId === visitId);
  useVisitDetailDiagnostics({
    state: visit ? "ready" : error ? "error" : loading ? "loading" : "unavailable",
    workCount: visit?.works.length,
    endReview: endVisit === "true",
  });
  if (!visit) {
    const opening = loading && !error;
    return (
      <VisitPage style={detail.page} scrollEnabled={!opening} bounces={false}>
        {opening ? (
          <VisitMessage loading skeleton="visit">
            Loading visit…
          </VisitMessage>
        ) : (
          <EmptyState
            inset={false}
            visual={<EmptySymbol name="building.columns" size={132} />}
            title={error ? "Couldn’t load this visit." : "Visit unavailable."}
            detail={
              error ? "Try opening the visit again." : "This visit may have been removed or belongs to another account."
            }
          >
            <EmptyActions action={{ label: "View collection", onPress: () => router.dismissTo("/collection") }} />
          </EmptyState>
        )}
      </VisitPage>
    );
  }
  return <VisitDetail key={`${owner}:${visitId}:${endVisit}`} visit={visit} endingVisit={endVisit === "true"} />;
}
function VisitDetail({ visit, endingVisit }: { visit: VisitSummary; endingVisit: boolean }) {
  // Only a closed visit counts as seen; one viewed while open is still new once it is ended.
  useEffect(() => {
    if (visit.endedAt !== null) markVisitSeen(visit.localId, visit.owner);
  }, [visit.localId, visit.owner, visit.endedAt]);
  const [search, setSearch] = useState("");
  const searchable = visit.works.length > 8;
  // Without its field a search could no longer be seen or cleared, so it ends with the field.
  if (!searchable && search) setSearch("");
  const { end, discard, move, visit: open } = useVenue();
  // The open visit saves only by ending it, whether opened from the visit band or reviewed for ending, and a
  // visibility change waits for that save.
  const ending = endingVisit || open?.localId === visit.localId;
  // The visit band covers Scan's venue pill, so the open visit carries its way to correct the museum scans match.
  const changeMuseum = open?.localId === visit.localId && !endingVisit;
  const notes = useRef<VisitNotesHandle>(null);
  const [draftVisibility, setDraftVisibility] = useState<VisitVisibility>();
  // A visibility picked on the open visit, held for Save & end visit.
  const heldVisibility = draftVisibility === visit.visibility ? undefined : draftVisibility;
  const [action, setAction] = useState<VisitAction>();
  // Turns away a second tap before the state that disables the controls has rendered.
  const running = useRef<VisitAction>(undefined);
  const startAction = (next: VisitAction) => {
    if (running.current) return false;
    running.current = next;
    setAction(next);
    return true;
  };
  const finishAction = () => {
    running.current = undefined;
    setAction(undefined);
  };
  const saving = action === "saving";
  const busy = action !== undefined;
  const { noteEdited, onDraftChange } = useNoteEdited(visit.reflection);
  const [noteFocused, setNoteFocused] = useState(false);
  const { scrollRef, regionRef, onScroll, onFieldChange, onFieldContentSizeChange } = useKeyboardReveal(noteFocused);
  // What the review holds for Save & end visit: a visibility, and on the end review the note too.
  const leave = useDiscardEditsGuard({
    edited: ending && (heldVisibility !== undefined || (endingVisit && noteEdited)),
    busy,
  });
  const [saveError, setSaveError] = useState<string>();
  const { fontScale } = useWindowDimensions();
  const width = useSafeAreaWidth();
  const [galleryWidth, setGalleryWidth] = useState(width - PanelLayout.paddingHorizontal * 2);
  const toastPadding = useHorizontalSafeAreaPadding();
  const columns = gridColumns(2, width, fontScale);
  const artworkWidth = (galleryWidth - Spacing.compact * (columns - 1)) / columns;
  const photos = useLiveQuery(selectAllArtworkPhotos(visit.owner), [visit.owner]);
  useReportError(photos.error, "visit.photos.load");
  const matches = useMemo(() => {
    const term = normalizeSearch(search);
    return visit.works.filter((work) => matchesSearch([work.title, work.artist], term));
  }, [visit.works, search]);
  // A long visit opens on the tiles that fit the screen, and the rest follow without holding the page up.
  const filtered = useDeferredValue(matches, matches.slice(0, OPENING_TILES));
  const generation = useOwnerGeneration();
  const sharing = useVisitSharing(
    visit.localId,
    visit.works.map((work) => work.localId),
  );
  const signedIn = visit.owner.startsWith("account:");
  const { controller, token } = sharing;
  const offline = isOffline(useNetworkState());
  // Waiting for a connection also repeats a check that failed offline once the phone reconnects.
  useFocusEffect(
    useCallback(() => {
      if (signedIn && token && generation && !offline) void controller.load();
    }, [controller, signedIn, token, generation, offline]),
  );
  const [changingVisibility, setChangingVisibility] = useState(false);
  const [visibilityError, setVisibilityError] = useState<{
    next: VisitVisibility;
    message: string;
  }>();
  // The journal keeps retrying on its own, so a change that failed here can still sync while the warning is up.
  const [lateSyncs, setLateSyncs] = useState(0);
  if (visibilityError && visit.syncedAt !== null && visit.visibility === visibilityError.next) {
    setVisibilityError(undefined);
    setLateSyncs(lateSyncs + 1);
  }
  const recheckPost = useEffectEvent(() => {
    if (signedIn && !sharing.profileRequired) void controller.load();
  });
  useEffect(() => {
    if (lateSyncs > 0) recheckPost();
  }, [lateSyncs]);
  const visibility = ending ? (heldVisibility ?? visit.visibility) : visit.visibility;
  const shared = visibility !== "private";
  const published = sharing.acknowledged?.status === "active";
  const postId = published ? sharing.acknowledged!.postId : null;
  // The status check only decides what this screen offers for a shared visit; sharing itself reports its own errors.
  // A retry clears the error as it starts, so the pill steps aside and returns only if the retry fails too.
  const shareCheckFailed = shared && !sharing.profileRequired && !!sharing.error;
  useAnnouncement(shareCheckFailed ? SHARE_CHECK_FAILED : undefined);
  // An unsynced row only means a pending change once a published version exists that the server still shows to a
  // different audience.
  const pendingChange =
    !ending && signedIn && visit.syncedAt === null && published && sharing.acknowledged?.audience !== visibility;
  const statusNote = changingVisibility
    ? "Updating…"
    : pendingChange || !!visibilityError
      ? "Visibility change pending"
      : ending
        ? undefined
        : published
          ? "Posted"
          : sharing.acknowledged
            ? "Not posted yet"
            : undefined;
  const openSharing = () =>
    router.push(
      signedIn
        ? {
            pathname: "/visit-share/[visitId]",
            params: { visitId: visit.localId },
          }
        : signInRoute("visit", visit.localId),
    );
  const linkArtwork = () =>
    router.push({
      pathname: "/link-artwork",
      params: { visitId: visit.localId },
    });
  function chooseVisibility(next: VisitVisibility, mayBePosted = published) {
    if (next === visibility) return;
    // Only a post shows a visit to others and a guest can't post, so a wider choice asks them to sign in, as Share visit
    // does, and the visit keeps its visibility. Sign-in returns to an open visit, which is shared only once it ends.
    if (!signedIn && next !== "private") {
      const sharedVisit = ending ? undefined : visit.localId;
      void afterNotesSave(() => router.push(signInRoute("visit", sharedVisit, next === "friends" ? next : undefined)));
      return;
    }
    const confirmation =
      !ending && mayBePosted && next !== "private" && isWiderAudience(next, visibility)
        ? CONFIRM_WIDER[next]
        : undefined;
    if (!confirmation) {
      void changeVisibility(next);
      return;
    }
    Alert.alert(confirmation.title, confirmation.message, [
      { text: "Cancel", style: "cancel" },
      {
        text: confirmation.action,
        onPress: () => {
          void changeVisibility(next);
        },
      },
    ]);
  }
  async function changeVisibility(next: VisitVisibility) {
    const session = captureOwner();
    if (session.owner !== visit.owner || changingVisibility) return;
    if (ending) {
      setDraftVisibility(next === visit.visibility ? undefined : next);
      return;
    }
    setChangingVisibility(true);
    setVisibilityError(undefined);
    try {
      await saveVisitVisibility(visit, next);
      if (signedIn && session.isCurrent() && !sharing.profileRequired) {
        await controller.load();
      }
    } catch (cause) {
      reportError(cause, "visit.visibility.save", {
        data: { visibility: next },
      });
      if (session.isOwnerCurrent()) {
        setVisibilityError({
          next,
          message: signedIn
            ? "Visibility could not sync. A published visit may keep its previous visibility."
            : "Visibility could not save. Try again.",
        });
      }
    } finally {
      if (session.isOwnerCurrent()) setChangingVisibility(false);
    }
  }
  // The open visit can end elsewhere (expiry, the visit band, another device) while a pick is held; it then applies as
  // any change to a closed visit would. Save & end visit and Discard visit end it here and settle the pick themselves.
  const applyHeldVisibility = useEffectEvent(async (cancelled: () => boolean) => {
    if (
      ending
      || heldVisibility === undefined
      || visit.endedAt === null
      || running.current === "saving"
      || running.current === "discarding"
    ) {
      return;
    }
    setDraftVisibility(undefined);
    if (!isWiderAudience(heldVisibility, visit.visibility)) {
      chooseVisibility(heldVisibility);
      return;
    }
    // Another phone may have posted since focus. Only a fresh unposted answer can skip confirmation.
    const session = captureOwner();
    const loaded = await controller.load();
    if (cancelled() || !session.isOwnerCurrent()) return;
    chooseVisibility(heldVisibility, !loaded || controller.getSnapshot().acknowledged?.status !== "private");
  });
  useEffect(() => {
    let cancelled = false;
    void applyHeldVisibility(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [ending, visit.endedAt]);
  /** Opens sharing or sign-in once any note still being edited has saved, so the owner change at sign-in can't drop it. */
  async function afterNotesSave(open: () => void) {
    const session = captureOwner();
    if (session.owner !== visit.owner || !startAction("opening")) return;
    try {
      if (!(await notes.current?.save()) || !session.isOwnerCurrent()) return;
      open();
    } finally {
      finishAction();
    }
  }
  const [dateError, setDateError] = useState<string>();
  async function changeDate(visitedOn: string) {
    const session = captureOwner();
    if (session.owner !== visit.owner || visitedOn === visit.visitedOn) return;
    setDateError(undefined);
    try {
      await move(visit.localId, {
        venueId: visit.venueId,
        venueName: visit.venueName,
        timeZone: visit.timeZone,
        visitedOn,
      });
    } catch (cause) {
      reportError(cause, "visit.move.date");
      if (session.isOwnerCurrent()) setDateError("The date could not be changed. Try again.");
    }
  }
  async function copyLink(id: string) {
    try {
      const copied = await setStringAsync(`artlog://visit/${encodeURIComponent(id)}`);
      if (copied) showToast("Visit link copied.");
      else showErrorToast("Couldn’t copy the link.", () => void copyLink(id));
    } catch (cause) {
      reportError(cause, "visit.share.copy-link", { level: "warning" });
      showErrorToast("Couldn’t copy the link.", () => void copyLink(id));
    }
  }
  async function save() {
    const session = captureOwner();
    if (session.owner !== visit.owner || !startAction("saving")) return;
    setSaveError(undefined);
    try {
      if (heldVisibility !== undefined) {
        await patchVisit(visit.localId, { visibility: heldVisibility }, visit.owner);
        if (!session.isOwnerCurrent()) return;
      }
      if (!(await notes.current?.save()) || !session.isOwnerCurrent()) return;
      await end(visit.localId);
      if (!session.isOwnerCurrent()) return;
      playSuccessHaptic();
      router.setParams({ endVisit: undefined });
      if (shared) {
        openSharing();
      } else {
        showToast("Visit saved.");
        if (router.canGoBack()) leave();
      }
    } catch (cause) {
      reportError(cause, "visit.save");
      if (session.isOwnerCurrent()) {
        playErrorHaptic();
        setSaveError("Couldn’t save visit. Try again.");
      }
    } finally {
      finishAction();
    }
  }
  const count = visit.works.length;
  /** The open visit is discarded like a draft; a saved one is deleted. Either way its artworks stay. */
  function confirmDiscard() {
    const message = [
      count > 0 && "Its artworks and photos stay in your collection.",
      published && "Its post will be removed.",
    ]
      .filter(Boolean)
      .join(" ");
    const action = ending ? "Discard Visit" : "Delete Visit";
    Alert.alert(ending ? "Discard this visit?" : "Delete this visit?", message || undefined, [
      { text: "Cancel", style: "cancel" },
      {
        text: action,
        style: "destructive",
        onPress: () => {
          void discardVisit();
        },
      },
    ]);
  }
  const navigation = useNavigation();
  async function discardVisit() {
    const session = captureOwner();
    if (session.owner !== visit.owner || !startAction("discarding")) return;
    try {
      await discard(visit.localId);
      if (!session.isOwnerCurrent()) return;
      showToast(ending ? "Visit discarded." : "Visit deleted.");
      // The error toast outlives the screen, so its Retry can arrive after the person has gone elsewhere.
      if (navigation.isFocused() && router.canGoBack()) leave();
    } catch (cause) {
      reportError(cause, "visit.discard");
      if (session.isOwnerCurrent()) {
        playErrorHaptic();
        showErrorToast(ending ? "Couldn’t discard the visit." : "Couldn’t delete the visit.", () => {
          void discardVisit();
        });
      }
    } finally {
      finishAction();
    }
  }
  return (
    <>
      {/* Native large-title collapse follows the first descendant; keep the scroll wrappers in the native tree. */}
      <View collapsable={false} style={[styles.page, detail.page]}>
        <View collapsable={false} style={{ flex: 1 }}>
          <VisitPage ref={scrollRef} onScroll={onScroll}>
            {saveError && (
              <Text accessibilityRole="alert" style={styles.error}>
                {saveError}
              </Text>
            )}
            <View style={{ gap: Spacing.two }}>
              <VisitDetailsFields
                visit={visit}
                visibility={visibility}
                disabled={busy}
                visibilityDisabled={busy || changingVisibility || sharing.busy}
                onMuseum={() => router.push({ pathname: "/visit-museum", params: { visitId: visit.localId } })}
                onDate={(value) => {
                  void changeDate(value);
                }}
                onVisibility={chooseVisibility}
              />
              {statusNote && <Text style={styles.caption}>{statusNote}</Text>}
              {visibilityError && (
                <View style={{ gap: 4 }}>
                  <Text accessibilityRole="alert" style={styles.error}>
                    {visibilityError.message}
                  </Text>
                  <GalleryButton
                    label="Retry visibility"
                    disabled={changingVisibility}
                    onPress={() => {
                      void changeVisibility(visibilityError.next);
                    }}
                  />
                </View>
              )}
              {dateError && (
                <Text accessibilityRole="alert" style={styles.error}>
                  {dateError}
                </Text>
              )}
            </View>
            {/* A line typed or a failed save makes the notes taller, so their new size is revealed too. */}
            <View ref={regionRef} onLayout={onFieldContentSizeChange}>
              {/* A note jotted mid-visit keeps autosaving; only the end-visit review holds it for Save. */}
              <VisitNotes
                ref={notes}
                visit={visit}
                autoSave={!endingVisit}
                editable={!saving}
                onDraftChange={onDraftChange}
                onFocusChange={setNoteFocused}
                onChange={onFieldChange}
              />
            </View>
            <View>
              <View style={detail.sectionLabel}>
                <Text accessibilityRole="header" style={styles.heading}>
                  {count > 0 ? `${count} ${count === 1 ? "artwork" : "artworks"}` : "Artworks"}
                </Text>
                {count > 0 && <GalleryButton label="Link artwork" icon="plus" onPress={linkArtwork} />}
              </View>
              {searchable && <VisitGallerySearch value={search} onChangeText={setSearch} />}
              <View onLayout={(event) => setGalleryWidth(event.nativeEvent.layout.width)} style={detail.grid}>
                {filtered.map((work) => {
                  const album = photos.data.filter(
                    (photo) =>
                      photo.owner === visit.owner
                      && photo.savedLocalId === work.localId
                      && photo.visitLocalId === visit.localId,
                  );
                  const cover =
                    album.find((photo) => photo.kind === "full")
                    ?? album.find((photo) => photo.kind !== "label")
                    ?? album[0];
                  return (
                    <WorkLink
                      key={work.localId}
                      work={work}
                      visitId={visit.localId}
                      style={{
                        width: artworkWidth,
                        flexShrink: 1,
                      }}
                    >
                      <VisitGalleryArtwork
                        title={work.title}
                        artist={work.artist}
                        photoCount={album.length}
                        width={artworkWidth}
                        path={cover?.path ?? work.cropPath}
                        syncing={!cover && cropSyncing(work)}
                      />
                    </WorkLink>
                  );
                })}
              </View>
              {matches.length === 0
                && filtered.length === 0
                && (search.trim() ? (
                  <SearchEmptyState title="No artworks found." detail="Try an artist or artwork title." />
                ) : (
                  <EmptyState
                    inset={false}
                    title="No artworks linked to this visit."
                    detail="Link a saved artwork to this visit."
                    visual={<EmptySymbol name="photo.on.rectangle" />}
                  >
                    <GalleryButton label="Link artwork" icon="plus" variant="filled" fullWidth onPress={linkArtwork} />
                  </EmptyState>
                ))}
            </View>
          </VisitPage>
          {shareCheckFailed && (
            <View collapsable={false} pointerEvents="box-none" style={[detail.toast, toastPadding]}>
              <ToastPill message={SHARE_CHECK_FAILED} actions={[retryAction(() => void controller.load())]} />
            </View>
          )}
        </View>
        {ending && (
          <VisitActionBar
            saving={saving}
            disabled={busy || changingVisibility}
            onSave={() => {
              void save();
            }}
            onDiscard={confirmDiscard}
          />
        )}
      </View>
      {(!ending || postId || changeMuseum) && (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel="Visit options" tintColor={Gallery.ink}>
            {changeMuseum && (
              <Stack.Toolbar.MenuAction
                icon="building.columns"
                onPress={() => router.push({ pathname: "/venue-picker", params: { mode: "change" } })}
              >
                Change Museum…
              </Stack.Toolbar.MenuAction>
            )}
            {!ending && (
              <Stack.Toolbar.MenuAction
                icon="square.and.arrow.up"
                disabled={busy}
                onPress={() => {
                  void afterNotesSave(openSharing);
                }}
              >
                {published ? "Edit Post…" : "Share Visit…"}
              </Stack.Toolbar.MenuAction>
            )}
            {postId && (
              <Stack.Toolbar.MenuAction
                icon="eye"
                onPress={() =>
                  router.push({
                    pathname: "/visit/[postId]",
                    params: { postId },
                  })
                }
              >
                View Post
              </Stack.Toolbar.MenuAction>
            )}
            {postId && sharing.acknowledged?.audience !== "private" && (
              <Stack.Toolbar.MenuAction
                icon="link"
                onPress={() => {
                  void copyLink(postId);
                }}
              >
                Copy Link
              </Stack.Toolbar.MenuAction>
            )}
            {!ending && (
              <Stack.Toolbar.MenuAction icon="trash" destructive disabled={busy} onPress={confirmDiscard}>
                Delete Visit…
              </Stack.Toolbar.MenuAction>
            )}
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      )}
    </>
  );
}

const detail = StyleSheet.create({
  page: { backgroundColor: Gallery.groupedBackground },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: Spacing.compact,
    rowGap: Spacing.content,
    paddingTop: Spacing.two,
  },
  sectionLabel: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    paddingTop: 8,
    minHeight: 44,
  },
  toast: {
    position: "absolute",
    left: Spacing.content,
    right: Spacing.content,
    bottom: Spacing.two,
    alignItems: "center",
  },
});
