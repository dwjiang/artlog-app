import { Stack, useRouter } from "expo-router";
import { useHeaderHeight, useIsFocused } from "expo-router/react-navigation";
import { StatusBar } from "expo-status-bar";
import { Fragment, useState } from "react";
import { View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { CollectionTabs, WallBackdrop } from "@/components/collection/collection-tabs";
import { EmptyState, EmptySymbol } from "@/components/empty-state";
import { FeedSkeleton, WallSkeleton } from "@/components/loading-skeleton";
import { usePaneRoom, usePaneSwitch } from "@/components/pane-scroll";
import { usePullToRefresh } from "@/components/pull-to-refresh";
import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { VisitAudienceFilter, type VisitAudienceFilterValue } from "@/components/visits/visit-visibility-picker";
import { Gallery, Spacing } from "@/constants/theme";
import { useScrollTitle } from "@/hooks/use-scroll-title";
import { isIOS26OrLater } from "@/lib/ios-version";
import { pageStatus } from "@/lib/social/cursor-pages";
import type { SharedVisit } from "@/lib/social/types";
import { useBlock } from "@/lib/social/use-block";
import { isMutualFriend, useFriends } from "@/lib/social/use-friends";
import { useCursorPages, useSocialQuery } from "@/lib/social/use-social-query";
import { useSocialSession } from "@/lib/social/use-social-session";
import { isLightWall } from "@/lib/wall/wall-layout";
import type { VisitVisibility } from "@/shared/journal/contracts";
import { socialErrorMessage } from "@/shared/social/errors";

import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { FriendshipControls } from "./friendship-controls";
import { InCommonSection } from "./in-common";
import { friendStat, MutualFriends, ProfileActionsSkeleton, ProfileHeader } from "./profile-header";
import { PublicWallView } from "./public-wall-view";
import { ReportToolbar } from "./report-toolbar";
import { PageFooter, SocialGate, SocialState, StateScreen } from "./social-state";
import { socialStyles } from "./social-styles";
import { VisitCard } from "./visit-card";
import { VisitFeed } from "./visit-feed";
import { VisitSeparator } from "./visit-separator";
import { useWallBehindBar } from "./wall-behind-bar";

const visitPage = (page: { page: SharedVisit[]; cursor: string | null; isDone: boolean }) => page;
const visitId = (visit: SharedVisit) => visit.postId;
const FILTERED_EMPTY: Record<VisitVisibility, string> = {
  private: "No private visits.",
  friends: "No friends-only visits.",
  public: "No public visits.",
};

export function ProfileScreen({ profileId }: { profileId: string }) {
  const session = useSocialSession();
  const router = useRouter();
  const headerHeight = useHeaderHeight();
  const { left, right, bottom } = useSafeAreaInsets();
  const [tab, setTab] = useState<"wall" | "visits">("wall");
  const [chosenAudience, setAudience] = useState<VisitAudienceFilterValue>("all");
  const [visitCount, setVisitCount] = useState<number>();
  const args = profileId && !session.offline ? { profileId: profileId as Id<"profiles"> } : "skip";
  // The wall, visits, and In common are read alongside the profile and drawn once it arrives. Reads leave in hook order:
  // the profile first, so nothing delays the name, and In common before the wall it would push down. Keep them out of
  // child components, whose effects React runs before this screen's.
  const profile = useSocialQuery(api.profiles.getPublic, args, session.key);
  const own = session.profileId === profileId;
  const relationship = useSocialQuery(
    api.friendships.getState,
    session.status === "ready" && !own ? args : "skip",
    session.key,
  );
  const blocked = relationship.data?.blocked === true;
  const friends = useFriends(session, profileId ? (profileId as Id<"profiles">) : undefined);
  const openFriends = () =>
    own
      ? router.push({ pathname: "/people", params: { filter: "friends" } })
      : router.push({ pathname: "/profile-friends", params: { profileId } });
  const blocking = useBlock(session);
  const inCommon = useSocialQuery(
    api.suggestions.inCommonWith,
    session.status === "ready" && !own && !blocked ? args : "skip",
    session.key,
  );
  const wall = useSocialQuery(api.walls.getPublic, blocked ? "skip" : args, session.key);
  const behindBar = useWallBehindBar();
  const shownWall = tab === "wall" && !blocked && !wall.error && profile.data ? wall.data : undefined;
  const wallpaper = shownWall ?? { color: Gallery.paper };
  // iOS 26 bars are clear over the content, so over a dark wall their title and status bar take its light ink; older
  // bars blur to a light material and keep ink.
  const darkWall = !!shownWall && isIOS26OrLater() && !isLightWall(shownWall.color);
  const {
    scrollRef,
    headingRef,
    measureHeading,
    onScroll: onTitleScroll,
  } = useScrollTitle(profile.data?.name ?? "", darkWall && behindBar.title ? Gallery.paper : Gallery.ink);
  const focused = useIsFocused();
  const canReadVisits = !session.offline && !!profile.data && !blocked;
  const audiences: VisitVisibility[] = own
    ? ["private", "friends", "public"]
    : relationship.data?.state === "accepted"
      ? ["friends", "public"]
      : [];
  // Ending a friendship removes the Friends choice, so the filter returns to every visit and stays there if the
  // friendship comes back. While the relationship loads, the choice is only hidden.
  const audienceGone = chosenAudience !== "all" && !audiences.includes(chosenAudience);
  if (audienceGone && relationship.data) setAudience("all");
  const audience = audienceGone ? "all" : chosenAudience;
  const visits = useCursorPages(
    api.sharedVisits.listByProfile,
    args !== "skip" && !blocked ? { ...args, ...(audience === "all" ? {} : { audience }) } : "skip",
    session.key,
    visitPage,
    visitId,
  );
  const room = usePaneRoom(scrollRef, {
    empty:
      blocked
      || (tab === "wall"
        ? !!wall.error || wall.data?.items.length === 0
        : !canReadVisits || (visits.done && visits.items.length === 0)),
  });
  usePaneSwitch(tab, () => room);
  const pull = usePullToRefresh({
    enabled: !!profile.data,
    refreshing: profile.refreshing || (tab === "wall" ? wall.refreshing : visits.refreshing),
    onRefresh: () => {
      profile.refresh();
      relationship.refresh();
      friends.refresh();
      if (tab === "wall") wall.refresh();
      else visits.refresh();
    },
  });
  // The header counts every visit the viewer can see, so it keeps the last full count while a filter is on.
  if (audience === "all" && visits.done && visits.items.length !== visitCount) setVisitCount(visits.items.length);
  if (session.offline) {
    return (
      <StateScreen>
        <SocialGate session={session} />
      </StateScreen>
    );
  }
  if (!profileId || profile.data === null || profile.error) {
    return (
      <StateScreen>
        {!profileId || profile.data === null ? (
          <SocialState
            action="Back to Home"
            onAction={() => {
              router.dismissAll();
              router.navigate("/");
            }}
            title="Profile unavailable."
            detail="This public profile is no longer available."
          />
        ) : (
          <SocialState
            title="Couldn’t load this profile."
            detail={socialErrorMessage(profile.error) ?? "Please try again."}
            action="Try again"
            onAction={profile.refresh}
          />
        )}
      </StateScreen>
    );
  }
  // The wallpaper reaches the screen edges, as on Collection; the wall hangs its artworks inside the safe area.
  const fullBleed = { marginLeft: -left, marginRight: -right };
  const emptyVisits = !blocked && tab === "visits" && room.empty;
  // UIKit adds the bar and home indicator insets. Extend only the white surface under the indicator.
  const minHeight = emptyVisits ? Math.max(0, room.viewport - headerHeight - bottom) : room.minHeight;
  // Until the profile arrives, the same layout draws ghosts in place of the header, actions, and the open section.
  const person = profile.data;
  const unblock = (blockRevision: number) => {
    if (person) blocking.unblock(person, blockRevision);
  };
  // Unrequested pages don't keep the header loading while pagination is idle.
  const countingVisits = !person || (canReadVisits && audience === "all" && visits.loading && !visits.error);
  return (
    <GestureHandlerRootView style={socialStyles.root}>
      {focused && darkWall && behindBar.status && <StatusBar style="light" />}
      {own && (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon="square.and.arrow.up"
            accessibilityLabel="Share Profile"
            tintColor={Gallery.ink}
            onPress={() => router.push({ pathname: "/share-profile", params: { profileId } })}
          />
          <Stack.Toolbar.Spacer width={8} />
          <Stack.Toolbar.Button tintColor={Gallery.ink} onPress={() => router.push("/edit-profile")}>
            Edit
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      )}
      {person && session.status !== "loading" && !own && (
        <ReportToolbar
          kind="profile"
          id={person.profileId}
          leading={
            <Stack.Toolbar.MenuAction
              icon="square.and.arrow.up"
              onPress={() => router.push({ pathname: "/share-profile", params: { profileId: person.profileId } })}
            >
              Share Profile…
            </Stack.Toolbar.MenuAction>
          }
        >
          {session.status === "ready" && relationship.data && (
            <Stack.Toolbar.MenuAction
              icon="hand.raised"
              destructive={!blocked}
              disabled={blocking.pending !== undefined}
              onPress={() => (blocked ? unblock(relationship.data!.blockRevision) : blocking.block(person))}
            >
              {blocked ? "Unblock…" : "Block…"}
            </Stack.Toolbar.MenuAction>
          )}
        </ReportToolbar>
      )}
      <SafeAreaScrollView
        ref={scrollRef}
        keyboardShouldPersistTaps="handled"
        // UIKit drops automatic insets while scrolling is off, then leaves the page under the bar once it is back on.
        // "always" keeps them for the ghosts, but would add side insets that the content already pads for.
        contentInsetAdjustmentBehavior={person || left || right ? "automatic" : "always"}
        bounces={!room.empty || !!pull.refreshControl}
        scrollEnabled={!!person}
        refreshControl={pull.refreshControl}
        onLayout={room.onLayout}
        onContentSizeChange={measureHeading}
        onScroll={(event) => {
          room.onScroll(event);
          onTitleScroll(event);
          behindBar.onScroll(event);
        }}
        contentContainerStyle={{ minHeight }}
      >
        <View>
          <ProfileHeader
            identity={person && { name: person.name, subtitle: `@${person.username}`, profile: person }}
            stats={[
              { noun: "artwork", count: person?.publishedWallCount },
              ...(visitCount !== undefined || countingVisits ? [{ noun: "visit", count: visitCount }] : []),
              ...friendStat(friends, openFriends),
            ]}
            headingRef={headingRef}
            onHeadingLayout={measureHeading}
          >
            {!own
              && (person ? (
                <>
                  <MutualFriends friends={friends.data?.filter(isMutualFriend) ?? []} onPress={openFriends} />
                  <FriendshipControls
                    key={`${session.key}:${profileId}`}
                    profileId={person.profileId}
                    session={session}
                    unblocking={blocking.pending === person.profileId}
                    onUnblock={unblock}
                  />
                </>
              ) : (
                <ProfileActionsSkeleton />
              ))}
          </ProfileHeader>
          {person && !own && !blocked && inCommon.data && <InCommonSection data={inCommon.data} />}
        </View>
        {blocked && person && <SocialState title={`You blocked ${person.name}.`} icon="hand.raised" />}
        {/* The scroll view's top edge sits under the transparent bar, so a see-through spacer the bar's height puts the
            pane switch's pinned point where Wall/Visits meet the bar. box-none keeps the header's buttons under the
            spacer tappable. */}
        {!blocked && (
          <View
            style={{ pointerEvents: "box-none", marginTop: -headerHeight, paddingTop: headerHeight, zIndex: 1 }}
            onLayout={room.onPinnedLayout}
          >
            <CollectionTabs
              surface={tab === "wall" ? wallpaper : "visits"}
              onSwitch={() => setTab(tab === "wall" ? "visits" : "wall")}
            />
          </View>
        )}
        {blocked ? null : tab === "wall" ? (
          <View style={fullBleed} onLayout={behindBar.onWallLayout}>
            {shownWall && person ? (
              <PublicWallView
                wall={shownWall}
                viewport={room.viewport}
                arrangedBy={person.name.split(" ")[0]}
                onSelect={(item) =>
                  router.push({
                    pathname: "/artwork",
                    params: { kind: "wall", itemId: item.itemId },
                  })
                }
              />
            ) : (
              <>
                <WallBackdrop wallpaper={wallpaper} joined />
                {wall.error ? (
                  <SocialState title="Couldn’t load this wall." action="Try again" onAction={wall.refresh} />
                ) : (
                  <WallSkeleton />
                )}
              </>
            )}
          </View>
        ) : (
          <View
            style={[
              fullBleed,
              {
                paddingLeft: left,
                paddingRight: right,
                paddingBottom: emptyVisits ? Spacing.five + bottom : 30,
                marginBottom: emptyVisits ? -bottom : 0,
                backgroundColor: Gallery.surface,
                flexGrow: 1,
              },
            ]}
          >
            {!person ? (
              <FeedSkeleton profile />
            ) : !canReadVisits ? (
              <SocialState
                title="Visits aren’t available here."
                detail="Shared visits aren’t available for this profile."
                icon="lock"
              />
            ) : (
              <VisitFeed key={session.key} session={session}>
                {audiences.length > 0 && !(audience === "all" && visits.done && visits.items.length === 0) && (
                  <View
                    style={{
                      paddingHorizontal: 20,
                      paddingVertical: 6,
                      flexDirection: "row",
                      justifyContent: "flex-end",
                    }}
                  >
                    <VisitAudienceFilter value={audience} choices={audiences} onChange={setAudience} />
                  </View>
                )}
                {visits.items.map((visit, index) => (
                  <Fragment key={visit.postId}>
                    {index > 0 && <VisitSeparator />}
                    <VisitCard
                      profileOwnerId={person.profileId}
                      visit={visit}
                      token={session.token}
                      viewerProfileId={session.profileId}
                      onBlock={session.status === "ready" ? blocking.block : undefined}
                    />
                  </Fragment>
                ))}
                {pageStatus(visits) === "done"
                  && visits.items.length === 0
                  && (audience === "all" ? (
                    <EmptyState
                      visual={<EmptySymbol name="calendar" tone="accent" size={80} />}
                      compactTitle
                      title="No shared visits yet."
                      detail={`When ${person.name.split(" ")[0]} shares a museum visit, it will appear here.`}
                    />
                  ) : (
                    <EmptyState title={FILTERED_EMPTY[audience]} />
                  ))}
                <PageFooter {...visits} count={visits.items.length} skeleton="profile" />
              </VisitFeed>
            )}
          </View>
        )}
      </SafeAreaScrollView>
    </GestureHandlerRootView>
  );
}
