import { useLocalSearchParams, useRouter } from "expo-router";
import { use, useEffect, useRef, useState } from "react";
import { type FlatList, StyleSheet, View } from "react-native";

import { WelcomePrompt } from "@/components/account/welcome-prompt";
import { GalleryButton } from "@/components/collection/gallery-button";
import { EmptyCard } from "@/components/empty-state";
import { FeedSkeleton } from "@/components/loading-skeleton";
import { usePaneRoom, usePaneSwitch } from "@/components/pane-scroll";
import { usePullToRefresh } from "@/components/pull-to-refresh";
import { SafeAreaFlatList } from "@/components/safe-area-scroll";
import { TabPageTitle } from "@/components/tab-page-title";
import { ThemedText as Text } from "@/components/themed-text";
import { NowCard, useNowCardScroll } from "@/components/visits/now-card";
import { VisitlessSavesCard } from "@/components/visits/visitless-saves-card";
import { WrapUpPrompt } from "@/components/visits/wrap-up-prompt";
import { Spacing } from "@/constants/theme";
import { useOwnerIdentityGeneration } from "@/lib/account/owner-store";
import { signInRoute } from "@/lib/account/sign-in-context";
import { isJudgesDemo } from "@/lib/judges-demo";
import { pageStatus } from "@/lib/social/cursor-pages";
import { canReadPublic } from "@/lib/social/social-status";
import type { SharedVisit } from "@/lib/social/types";
import { UnseenNotificationCount } from "@/lib/social/unseen-notifications";
import { useBlock } from "@/lib/social/use-block";
import { useCursorPages, useSocialQuery } from "@/lib/social/use-social-query";
import { useSocialSession } from "@/lib/social/use-social-session";
import { useSuggestions } from "@/lib/social/use-suggestions";
import { useVenue } from "@/lib/venue/use-venue";

import { api } from "../../../convex/_generated/api";
import { AvatarStack } from "./avatar-stack";
import { HomeToolbar, type Feed } from "./home-toolbar";
import { SocialInvitation } from "./social-invitation";
import { loadingFirstPage, PageFooter, SocialGate } from "./social-state";
import { socialStyles } from "./social-styles";
import { SuggestionList, SuggestionStrip } from "./suggested-people";
import { VisitCard } from "./visit-card";
import { VisitFeed } from "./visit-feed";
import { VisitSeparator } from "./visit-separator";

// Suggestions sit above the Friends feed only until there are enough friends for the feed to carry the screen.
const STRIP_FRIEND_LIMIT = 5;
const FIRST_FEED_PAGE = 4;
const feedPage = (result: { page: SharedVisit[]; cursor: string | null; isDone: boolean }) => result;
const visitId = (visit: SharedVisit) => visit.postId;
const INVITATION_FACES = (["vermeer", "sunflowers", "klee"] as const).map((avatar) => ({ profileId: avatar, avatar }));

export const HOME_TITLE = "Artlog";

export function HomeScreen() {
  const [dismissedPrompt, setDismissedPrompt] = useState(false);
  // A choice belongs to the account it was made under, so signing in or switching accounts lands afresh.
  const identity = useOwnerIdentityGeneration();
  const [choice, setChoice] = useState<{ identity: number; tab: Feed }>();
  const chosenTab = choice?.identity === identity ? choice.tab : undefined;
  const choose = (tab: Feed) => setChoice({ identity, tab });
  // Posting a visit returns here naming the feed it landed in; each post carries its own stamp so a repeat lands too.
  const { feed: requestedFeed, posted } = useLocalSearchParams<{ feed?: string; posted?: string }>();
  const [appliedPost, setAppliedPost] = useState<string>();
  const request = posted && (requestedFeed === "friends" || requestedFeed === "global") ? posted : undefined;
  if (request && request !== appliedPost) {
    setAppliedPost(request);
    setChoice({ identity, tab: requestedFeed as Feed });
  }
  const session = useSocialSession();
  const blocking = useBlock(session);
  const guest = session.status === "signed-out";
  // Friends needs a profile; Global is open to guests and to accounts that have not created one yet.
  const canBrowseFriends = session.status === "ready";
  const canBrowseGlobal = canReadPublic(session.status);
  // Keep both subscriptions alive so switching feeds retains loaded pages instead of flashing the skeleton. Each starts
  // while the session is still loading so its first page arrives with the session's answer.
  const friendsFeed = useCursorPages(
    api.sharedVisits.listFeed,
    canBrowseFriends || session.prefetch.profile ? {} : "skip",
    session.key,
    feedPage,
    visitId,
    { report: canBrowseFriends, firstPageSize: FIRST_FEED_PAGE },
  );
  const globalFeed = useCursorPages(
    api.sharedVisits.listPublic,
    canBrowseGlobal || session.prefetch.public ? {} : "skip",
    session.key,
    feedPage,
    visitId,
    { report: canBrowseGlobal, firstPageSize: FIRST_FEED_PAGE },
  );
  // Profiles land on Friends when it has visits or fails to load, and on Global when it is empty. The first answer
  // sticks so a later friend post cannot pull the reader off Global.
  const [landing, setLanding] = useState<{ profileId: typeof session.profileId; tab: Feed }>();
  const friendsLanding =
    friendsFeed.items.length > 0 || friendsFeed.error ? "friends" : friendsFeed.done ? "global" : undefined;
  if (canBrowseFriends && friendsLanding && landing?.profileId !== session.profileId) {
    setLanding({ profileId: session.profileId, tab: friendsLanding });
  }
  const landed = landing && landing.profileId === session.profileId ? landing.tab : undefined;
  const tab = chosenTab ?? (canBrowseFriends ? landed : session.status === "loading" ? undefined : "global");
  const canBrowse = tab === "global" ? canBrowseGlobal : canBrowseFriends;
  const feed = tab === "global" ? globalFeed : friendsFeed;
  // Fill the split opening page and rebuild any later pages invalidated by a live reorder.
  const refill = canBrowse && feed.canLoadMore && feed.validLength < Math.max(2, feed.requestedPages);
  useEffect(() => {
    if (refill) feed.loadMore();
  }, [refill, feed]);
  const router = useRouter();
  const requests = useSocialQuery(api.profiles.requests, canBrowseFriends ? {} : "skip", session.key).data?.length ?? 0;
  const unseen = use(UnseenNotificationCount);
  const suggestions = useSuggestions(session);
  const suggestionActions = {
    session,
    onDismiss: suggestions.dismiss,
    refresh: suggestions.refresh,
    seeAll: () => router.push("/people"),
  };
  const showStrip =
    tab === "friends"
    && friendsFeed.items.length > 0
    && suggestions.friendCount !== undefined
    && suggestions.friendCount < STRIP_FRIEND_LIMIT
    && suggestions.people.length > 0;
  const items = canBrowse ? feed.items : [];
  const opening = canBrowse ? loadingFirstPage(feed, items.length) : session.status === "loading";
  const list = useRef<FlatList<SharedVisit>>(null);
  const room = usePaneRoom(list, { empty: items.length === 0 });
  // Keep UIKit from clamping the scroll position while invalidated rows are out of the list.
  const minHeight =
    room.minHeight && (refill || feed.loading) ? room.viewport + Math.max(room.pinned, room.offset()) : room.minHeight;
  const [titleEnd, setTitleEnd] = useState(0);
  // Header cards load independently of the feed; the title alone does not count as content.
  const hasHeaderContent = room.pinned > titleEnd;
  usePaneSwitch(tab ?? "", () => room);
  const { onCardLayout, onScroll: onNowCardScroll } = useNowCardScroll();
  // During a visit the Now card leads Home, so an empty feed sits beneath it as a card instead of filling the page.
  const card = !!useVenue().visit;
  const shareProfile = () => router.push("/share-profile");
  const invitation = guest && !dismissedPrompt && !isJudgesDemo();
  const pull = usePullToRefresh({
    enabled: canBrowse,
    refreshing: feed.refreshing,
    onRefresh: feed.refresh,
  });
  return (
    <>
      {/* Guests see these too; each page asks them to sign in. */}
      <HomeToolbar requests={requests} unseen={unseen} feed={tab} onFeedChange={choose} />
      <WelcomePrompt />
      <WrapUpPrompt />
      <VisitFeed key={session.key} session={session}>
        <SafeAreaFlatList
          ref={list}
          keyboardShouldPersistTaps="handled"
          style={socialStyles.root}
          contentContainerStyle={[socialStyles.content, { paddingBottom: room.empty ? 0 : 28, minHeight }]}
          contentInsetAdjustmentBehavior="automatic"
          bounces={!room.empty || !!pull.refreshControl}
          scrollEnabled={!opening || hasHeaderContent}
          onLayout={room.onLayout}
          onScroll={(event) => {
            room.onScroll(event);
            onNowCardScroll(event);
          }}
          data={items}
          keyExtractor={visitId}
          ItemSeparatorComponent={VisitSeparator}
          initialNumToRender={FIRST_FEED_PAGE}
          maxToRenderPerBatch={FIRST_FEED_PAGE}
          renderItem={({ item }) => (
            <VisitCard
              visit={item}
              token={session.token}
              viewerProfileId={session.profileId}
              onBlock={session.status === "ready" ? blocking.block : undefined}
            />
          )}
          refreshControl={pull.refreshControl}
          ListHeaderComponent={
            <>
              <TabPageTitle onLayout={({ nativeEvent: { layout } }) => setTitleEnd(layout.y + layout.height)}>
                {HOME_TITLE}
              </TabPageTitle>
              {invitation && (
                <View style={styles.invitation}>
                  <EmptyCard
                    title="Add your friends."
                    detail="Sign in to see the museum visits and artworks they share."
                    visual={<AvatarStack people={INVITATION_FACES} size={40} />}
                    action={{ label: "Sign In", onPress: () => router.push(signInRoute("friends")) }}
                    secondaryAction={{ label: "Not Now", onPress: () => setDismissedPrompt(true) }}
                  />
                </View>
              )}
              <NowCard onLayout={onCardLayout} />
              <VisitlessSavesCard />
              {/* Each feed starts here; the suggestion strip below belongs to Friends. */}
              <View testID="home-feed-start" onLayout={room.onPinnedLayout} />
              {showStrip && <SuggestionStrip people={suggestions.people} {...suggestionActions} />}
            </>
          }
          ListEmptyComponent={
            !canBrowse ? (
              session.status === "loading" ? (
                <FeedSkeleton label="Loading your account…" />
              ) : invitation ? undefined : (
                // A guest's invitation above already asks them to sign in for friends; dismissed, the gate takes over.
                <View style={!hasHeaderContent && styles.gate}>
                  <SocialGate session={session} onBrowseGlobal={() => choose("global")} card />
                </View>
              )
            ) : pageStatus(feed) === "done" ? (
              tab === "global" ? (
                <SocialInvitation
                  card
                  title="No public visits yet."
                  detail="Find friends to see their collections."
                  action={{ label: "Find friends", onPress: () => router.push("/people") }}
                  secondaryAction={{ label: "Scan an artwork", onPress: () => router.navigate("/scan") }}
                />
              ) : suggestions.people.length > 0 ? (
                card ? (
                  <View>
                    <EmptyCard
                      title="No visits from friends yet."
                      detail="Add friends to see the museum visits they share."
                      action={{ label: "Share your profile", icon: "qrcode", onPress: shareProfile }}
                    />
                    <SuggestionList people={suggestions.people.slice(0, 5)} {...suggestionActions} />
                  </View>
                ) : (
                  <View>
                    <View style={styles.emptyFeed}>
                      <Text variant="section" accessibilityRole="header">
                        No visits from friends yet.
                      </Text>
                      <Text themeColor="textSecondary">Add friends to see the museum visits they share.</Text>
                    </View>
                    <SuggestionList people={suggestions.people.slice(0, 5)} {...suggestionActions} />
                    <View style={styles.emptyFeedAction}>
                      <GalleryButton
                        label="Share your profile"
                        icon="qrcode"
                        variant="outlined"
                        fullWidth
                        onPress={shareProfile}
                      />
                    </View>
                  </View>
                )
              ) : (
                <SocialInvitation
                  card
                  title="No visits from friends yet."
                  detail="Add friends to see the museum visits they share."
                  action={{ label: "Find friends", onPress: () => router.push("/people") }}
                  secondaryAction={{ label: "Browse Global", onPress: () => choose("global") }}
                />
              )
            ) : undefined
          }
          ListFooterComponent={
            canBrowse ? <PageFooter {...feed} count={feed.items.length} skeleton="feed" /> : undefined
          }
          onEndReached={canBrowse ? feed.loadMore : undefined}
          onEndReachedThreshold={0.4}
        />
      </VisitFeed>
    </>
  );
}

const styles = StyleSheet.create({
  invitation: { paddingBottom: Spacing.three },
  gate: { paddingTop: Spacing.six },
  emptyFeed: { paddingHorizontal: Spacing.three, paddingTop: Spacing.three, gap: Spacing.one },
  emptyFeedAction: { paddingHorizontal: Spacing.three, paddingTop: Spacing.three },
});
