import { useMutation } from "convex/react";
import { useRouter } from "expo-router";
import { use, useEffect, useState } from "react";
import { ActionSheetIOS, StyleSheet, useWindowDimensions, View } from "react-native";

import { DisplayMedia } from "@/components/artwork/display-media";
import { GalleryIconButton } from "@/components/collection/gallery-icon-button";
import { openMuseum } from "@/components/explore/explore-routes";
import { LoadingRing } from "@/components/loading-ring";
import { MotionPressable } from "@/components/motion-pressable";
import { ThemedText as Text } from "@/components/themed-text";
import { ArtBand } from "@/components/visits/art-band";
import { VisitSymbol } from "@/components/visits/visit-ui";
import { VISIT_VISIBILITY } from "@/components/visits/visit-visibility-picker";
import { Gallery, Spacing } from "@/constants/theme";
import { formatVisitDate } from "@/lib/journal/history";
import { reportError } from "@/lib/observability";
import { reportHref } from "@/lib/social/report";
import type { SharedVisit } from "@/lib/social/types";
import { useCursorPages } from "@/lib/social/use-social-query";
import { useSocialSession } from "@/lib/social/use-social-session";
import { showErrorToast, showToast } from "@/lib/ui/toast";
import { socialErrorMessage } from "@/shared/social/errors";

import { api } from "../../../convex/_generated/api";
import { ProfileAvatar } from "./profile-avatar";
import { PageFooter } from "./social-state";
import { profileHref, TaggedText } from "./tagged-text";
import { ArtworkProgressContext } from "./visit-feed";
import { VisitReactions } from "./visit-reactions";
import { WentWithLine } from "./went-with-line";

const artworksPage = (visit: SharedVisit) => visit.artworks;
const artworkId = (item: SharedVisit["artworks"]["page"][number]) => item.itemId;
// Feed pages scan only the original highlights, so a finished page can still omit surviving artworks.
const hasMoreArtworks = (visit: SharedVisit) =>
  !visit.artworks.isDone || (visit.artworkCount ?? 0) > visit.artworks.page.length;

/** The visit's artworks on its wallpaper. The card arrives with the first few; the rest load at the end of the row. */
function VisitArt({ visit, token }: { visit: SharedVisit; token?: string | null }) {
  const router = useRouter();
  const session = useSocialSession();
  const progress = use(ArtworkProgressContext);
  const { postId, revision } = visit;
  const [resume] = useState(() => {
    const saved = progress?.get(postId);
    return saved?.revision === revision ? saved : undefined;
  });
  const [more, setMore] = useState(!!resume?.pages);
  const [failedCrops, setFailedCrops] = useState<Record<string, number>>({});
  const loadRest = more || visit.artworks.page.length === 0;
  const rest = useCursorPages(
    api.sharedVisits.get,
    loadRest ? { postId: visit.postId } : "skip",
    session.key,
    artworkId,
    { select: artworksPage },
  );
  const first = new Set(visit.artworks.page.map(artworkId));
  const extra = loadRest ? rest.items.filter((item) => !first.has(item.itemId)) : [];
  const artworks = [...visit.artworks.page, ...extra];
  const { canLoadMore, loadMore, requestedPages, validLength } = rest;
  // Rebuild through fresh cursors, even if another reorder interrupts the restore.
  const pages = loadRest ? Math.max(requestedPages, resume?.pages ?? 0) : 0;
  useEffect(() => {
    if (!progress || !pages) return;
    const saved = progress.get(postId);
    progress.set(postId, { revision, pages, offset: saved?.revision === revision ? saved.offset : 0 });
  }, [progress, postId, revision, pages]);
  // Later pages start over from the first artwork, so keep loading until one adds an artwork the card lacks.
  const needsPage = loadRest && (extra.length === 0 || validLength < pages);
  useEffect(() => {
    if (needsPage && canLoadMore) loadMore();
  }, [needsPage, canLoadMore, loadMore]);
  return (
    <>
      <ArtBand
        wallpaper={visit}
        initialOffset={resume?.offset}
        onOffsetChange={(offset) => progress?.set(postId, { revision, pages, offset })}
        artworks={artworks.map(({ itemId, artwork, photos, framed }) => {
          const cropRevision =
            framed?.media.kind === "photo" && photos?.[0] ? framed.media.reference.cropRevision : undefined;
          const picture = cropRevision !== undefined && failedCrops[itemId] === cropRevision ? undefined : framed;
          const media = picture?.media ?? photos?.[0] ?? artwork.media;
          return {
            key: itemId,
            title: artwork.title,
            artist: artwork.artist,
            aspect: media.width / media.height,
            photoCount: photos?.length,
            frame: picture?.frame,
            onPress: () =>
              router.push({
                pathname: "/artwork",
                params: { kind: "visit", postId: visit.postId, itemId },
              }),
            renderImage: (size) => (
              <DisplayMedia
                media={media}
                label={artwork.title}
                token={token}
                feedSize
                {...size}
                onError={
                  picture && cropRevision !== undefined
                    ? () => setFailedCrops((previous) => ({ ...previous, [itemId]: cropRevision }))
                    : undefined
                }
              />
            ),
          };
        })}
        onEndReached={() => {
          if (!hasMoreArtworks(visit)) return;
          if (loadRest) loadMore();
          else setMore(true);
        }}
        footer={loadRest && rest.loading ? <LoadingRing accessibilityLabel="Loading more artworks" /> : undefined}
      />
      {loadRest && rest.error && <PageFooter {...rest} count={artworks.length} noun="artworks" />}
    </>
  );
}

export function VisitCard({
  visit,
  token,
  viewerProfileId,
  openComments = false,
  profileOwnerId,
  onBlock,
}: {
  visit: SharedVisit;
  token?: string | null;
  viewerProfileId?: string;
  openComments?: boolean;
  profileOwnerId?: string;
  /** Offers Block in the card's menu; signed-in viewers with a profile only. */
  onBlock?: (author: SharedVisit["author"]) => void;
}) {
  const router = useRouter();
  const { fontScale } = useWindowDimensions();
  const leaveVisit = useMutation(api.visitCompanions.leave);
  const { author, venue, visitedOn, audience, companions } = visit;
  const hasArtworks = visit.artworks.page.length > 0 || hasMoreArtworks(visit);
  const openProfile = () => router.push(profileHref(author.profileId));
  const others = author.profileId !== viewerProfileId;
  const leave = () =>
    leaveVisit({ postId: visit.postId }).then(
      () => showToast("Removed from this visit."),
      (cause: unknown) => {
        reportError(cause, "social.visit.leave");
        showErrorToast(socialErrorMessage(cause) ?? "Couldn’t remove you from this visit.", leave);
      },
    );
  const companion = companions.some((person) => person.profileId === viewerProfileId);
  const actions = [
    { label: `View ${author.name}’s Profile`, run: openProfile },
    ...(companion ? [{ label: "Remove Me from This Visit", run: () => void leave() }] : []),
    ...(others ? [{ label: "Report Visit", run: () => router.push(reportHref("sharedVisit", visit.postId)) }] : []),
    ...(others && onBlock ? [{ label: `Block ${author.name}`, run: () => onBlock(author) }] : []),
  ];
  const openMenu = () =>
    ActionSheetIOS.showActionSheetWithOptions(
      {
        options: [...actions.map((action) => action.label), "Cancel"],
        cancelButtonIndex: actions.length,
        destructiveButtonIndex: others && onBlock ? actions.length - 1 : undefined,
      },
      (index) => actions[index]?.run(),
    );
  const metadata = (
    <View style={styles.metadata}>
      <Text style={styles.feedDate}>
        <Text accessibilityLabel={formatVisitDate(visitedOn)}>
          {formatVisitDate(visitedOn, { year: !!profileOwnerId })}
        </Text>
        {venue.city && ` · ${venue.city}`}
      </Text>
      {audience !== "public" && (
        <View style={styles.reach}>
          <VisitSymbol name={VISIT_VISIBILITY[audience].icon} size={11} />
          <Text style={styles.feedDate}>{audience === "private" ? "Only you" : "Friends"}</Text>
        </View>
      )}
    </View>
  );
  return (
    <View style={styles.card}>
      <View style={styles.feedHeading}>
        {profileOwnerId === author.profileId ? (
          <View style={styles.identity}>{metadata}</View>
        ) : (
          <MotionPressable
            accessibilityRole="button"
            accessibilityLabel={`View ${author.name}’s profile`}
            accessibilityHint={`Visit to ${venue.name} on ${formatVisitDate(visitedOn)}`}
            onPress={openProfile}
            style={styles.byline}
          >
            <ProfileAvatar name={author.name} photoUrl={author.photoUrl} avatar={author.avatar} size={42} />
            <View style={styles.identity}>
              <Text style={styles.feedName}>{author.name}</Text>
              {metadata}
            </View>
          </MotionPressable>
        )}
        <GalleryIconButton icon="ellipsis" label="More options" onPress={openMenu} />
      </View>
      <MotionPressable
        accessibilityRole="button"
        accessibilityLabel={venue.city ? `${venue.name}, ${venue.city}` : venue.name}
        accessibilityHint="Opens the museum"
        onPress={() => openMuseum(venue.venueId)}
        style={profileOwnerId ? styles.profileMuseum : styles.museum}
      >
        <Text variant="section" style={fontScale <= 1.4 && styles.museumName}>
          {venue.name}
        </Text>
      </MotionPressable>
      {companions.length > 0 && <WentWithLine people={companions} style={styles.wentWith} />}
      {!!visit.reflection && (
        <TaggedText selectable mentions={visit.mentions} style={styles.notes}>
          {visit.reflection}
        </TaggedText>
      )}
      {hasArtworks && (
        <View style={styles.art}>
          <VisitArt key={visit.revision} visit={visit} token={token} />
        </View>
      )}
      <VisitReactions visit={visit} openComments={openComments} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    paddingHorizontal: Spacing.content,
    paddingTop: Spacing.three,
    paddingBottom: Spacing.compact,
    backgroundColor: Gallery.surface,
  },
  feedHeading: { flexDirection: "row", alignItems: "center", gap: 8, marginRight: -10 },
  byline: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44 },
  identity: { flex: 1, gap: 2 },
  feedName: { fontSize: 16, lineHeight: 22, fontWeight: "600", color: Gallery.ink },
  metadata: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8 },
  feedDate: { fontSize: 14, lineHeight: 19, color: Gallery.muted },
  reach: { flexDirection: "row", alignItems: "center", gap: 3 },
  museum: { minHeight: 44, justifyContent: "center", marginTop: 4 },
  profileMuseum: { minHeight: 44, justifyContent: "flex-start" },
  museumName: { fontSize: 23, lineHeight: 28, letterSpacing: -0.65 },
  wentWith: { marginBottom: Spacing.two },
  notes: { marginVertical: Spacing.one, fontSize: 16, lineHeight: 22, color: Gallery.ink },
  art: { marginHorizontal: -Spacing.content, marginTop: Spacing.two },
});
