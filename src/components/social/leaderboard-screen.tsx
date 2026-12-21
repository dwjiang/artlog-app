import { router, Stack } from "expo-router";
import { useRef, useState } from "react";
import { type FlatList, StyleSheet, View, useWindowDimensions } from "react-native";

import { SignInActions } from "@/components/account/sign-in-actions";
import { ActionStack } from "@/components/action-stack";
import { ChoiceMenu } from "@/components/choice-menu";
import { GalleryButton } from "@/components/collection/gallery-button";
import { NativeSegmentedPicker } from "@/components/collection/native-segmented-picker";
import { EmptyState } from "@/components/empty-state";
import { EmptyPodium } from "@/components/empty-state-art";
import { Ghost, LoadingSkeleton } from "@/components/loading-skeleton";
import { MotionPressable } from "@/components/motion-pressable";
import { usePaneRoom, usePaneSwitch } from "@/components/pane-scroll";
import { usePullToRefresh } from "@/components/pull-to-refresh";
import { SafeAreaFlatList } from "@/components/safe-area-scroll";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, PanelCorners, Spacing } from "@/constants/theme";
import { signInRoute } from "@/lib/account/sign-in-context";
import { useAccount } from "@/lib/account/use-account";
import { needsToJoin } from "@/lib/social/social-status";
import { useLeaderboardChoice, type LeaderboardChoice } from "@/lib/social/use-leaderboard-choice";
import { useSocialQuery } from "@/lib/social/use-social-query";
import { useSocialSession } from "@/lib/social/use-social-session";

import { api } from "../../../convex/_generated/api";
import { LeaderboardParticipation } from "./leaderboard-participation";
import { ProfileAvatar } from "./profile-avatar";
import { SocialGate, SocialState } from "./social-state";
import { profileHref } from "./tagged-text";

export function LeaderboardScreen() {
  const session = useSocialSession();
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale > 1.4;
  const { choice, loaded, changeChoice, error: preferenceError } = useLeaderboardChoice();
  const { audience, metric } = choice;
  const ready = session.status === "ready";
  const guest = needsToJoin(session.status);
  // The stored choice decides which board and gate open, so neither shows before it arrives.
  const canBrowse = loaded && (ready || (audience === "global" && guest));
  const board = useSocialQuery(api.leaderboards.list, canBrowse ? choice : "skip", session.key);
  const participation = useSocialQuery(api.leaderboards.preference, ready ? {} : "skip", session.key);
  const [participationOpen, setParticipationOpen] = useState(false);
  function manageParticipation() {
    if (guest) {
      setParticipationOpen(false);
      router.push(session.status === "signed-out" ? signInRoute("leaderboards") : "/create-profile");
    } else {
      setParticipationOpen(true);
    }
  }
  const rows = board.data?.rows ?? [];
  const opening = !loaded || (canBrowse && !board.data && !board.error && !board.refreshing);
  const list = useRef<FlatList<(typeof rows)[number]>>(null);
  const room = usePaneRoom(list, { empty: rows.length === 0 });
  usePaneSwitch(`${audience}:${metric}`, () => room);
  const pull = usePullToRefresh({
    enabled: canBrowse,
    refreshing: board.refreshing,
    onRefresh: board.refresh,
  });
  // A preference that hasn't loaded isn't assumed to be "off".
  const outside = guest || participation.data === "off";
  const unit = metric === "visits" ? "visit" : "artwork";
  const filter = (update: Partial<LeaderboardChoice>) => {
    changeChoice(update);
  };
  return (
    <>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          icon="person.2.badge.gearshape"
          accessibilityLabel={outside ? "Join the leaderboard" : "Manage participation"}
          tintColor={Gallery.ink}
          hidden={!ready && !guest}
          onPress={manageParticipation}
        />
      </Stack.Toolbar>
      <SafeAreaFlatList
        ref={list}
        style={styles.root}
        contentInsetAdjustmentBehavior="automatic"
        bounces={!room.empty || !!pull.refreshControl}
        scrollEnabled={!opening}
        contentContainerStyle={{ paddingBottom: room.empty ? 0 : 24, minHeight: room.minHeight }}
        onLayout={room.onLayout}
        onScroll={room.onScroll}
        initialNumToRender={15}
        refreshControl={pull.refreshControl}
        ListHeaderComponent={
          <View style={styles.filters} onLayout={room.onHeaderLayout}>
            <NativeSegmentedPicker
              grouped
              label="Leaderboard audience"
              value={audience}
              onChange={(value) => filter({ audience: value })}
              options={[
                { value: "friends", label: "Friends" },
                { value: "global", label: "Global" },
              ]}
            />
            <View style={styles.filterRow}>
              <ChoiceMenu
                label="Rank by"
                value={metric}
                onChange={(value) => filter({ metric: value })}
                options={[
                  { value: "visits", label: "Museum Visits" },
                  { value: "artworks", label: "Artworks" },
                ]}
              />
            </View>
          </View>
        }
        data={rows}
        keyExtractor={(row) => row.profile.profileId}
        renderItem={({ item, index }) => {
          const own = item.profile.profileId === session.profileId;
          const aboveOwn = rows[index + 1]?.profile.profileId === session.profileId;
          const tied = rows[index - 1]?.rank === item.rank || rows[index + 1]?.rank === item.rank;
          return (
            <View>
              <MotionPressable
                accessibilityRole="button"
                accessibilityLabel={`${tied ? "Tied rank" : "Rank"} ${item.rank}, ${item.profile.name}${own ? ", you" : ""}, ${item.score} ${unit}${item.score === 1 ? "" : "s"}. Open public profile.`}
                onPress={() => router.push(profileHref(item.profile.profileId))}
                style={[
                  rankingRowStyle(index, rows.length),
                  own && styles.ownRow,
                  aboveOwn && styles.noSeparator,
                  largeText && { flexWrap: "wrap" },
                ]}
              >
                <Text style={[styles.rank, own && styles.ownRank, { minWidth: 25 * fontScale }]}>{item.rank}</Text>
                <ProfileAvatar
                  name={item.profile.name}
                  photoUrl={item.profile.photoUrl}
                  avatar={item.profile.avatar}
                  size={36}
                />
                <View style={styles.nameRow}>
                  <Text style={styles.name}>{item.profile.name}</Text>
                  {own && <Text style={[styles.caption, { fontWeight: "600" }]}>You</Text>}
                </View>
                <Text style={styles.score}>{item.score}</Text>
              </MotionPressable>
            </View>
          );
        }}
        ListEmptyComponent={
          !loaded ? (
            <LeaderboardSkeleton />
          ) : !canBrowse ? (
            guest ? (
              <EmptyState
                title={
                  session.status === "signed-out"
                    ? "Sign in to see friends’ rankings."
                    : "Create a profile to see friends’ rankings."
                }
                detail="Rankings show saved artwork and visit totals. You can browse Global without a profile."
                visual={<EmptyPodium />}
              >
                <ActionStack
                  textActions={
                    <GalleryButton label="Browse Global" fullWidth onPress={() => filter({ audience: "global" })} />
                  }
                >
                  {session.status === "signed-out" ? (
                    <LeaderboardSignIn />
                  ) : (
                    <GalleryButton
                      label="Create your profile"
                      variant="filled"
                      fullWidth
                      onPress={() => router.push("/create-profile")}
                    />
                  )}
                </ActionStack>
              </EmptyState>
            ) : (
              <SocialGate session={session} />
            )
          ) : board.error ? (
            <SocialState title="Couldn’t load the leaderboard." action="Try again" onAction={board.refresh} />
          ) : !board.data ? (
            <LeaderboardSkeleton />
          ) : (
            <EmptyState
              title={audience === "friends" ? "No friends on this leaderboard yet." : "No rankings yet."}
              detail={
                audience === "friends"
                  ? "Add friends to see their shared activity totals."
                  : metric === "visits"
                    ? "Log a museum visit to get started."
                    : "Scan an artwork to get started."
              }
              visual={<EmptyPodium />}
            >
              <ActionStack
                textActions={
                  audience === "friends" && (
                    <GalleryButton label="Browse Global" fullWidth onPress={() => filter({ audience: "global" })} />
                  )
                }
              >
                <GalleryButton
                  label={audience === "friends" ? "Find friends" : metric === "visits" ? "Add visit" : "Scan artwork"}
                  variant="filled"
                  fullWidth
                  onPress={() => {
                    if (audience === "friends") {
                      router.push("/people");
                    } else if (metric === "visits") {
                      router.push("/visit-add");
                    } else {
                      router.dismissAll();
                      router.navigate("/scan");
                    }
                  }}
                />
              </ActionStack>
            </EmptyState>
          )
        }
        ListFooterComponent={
          preferenceError || (rows.length > 0 && metric === "artworks") ? (
            <View style={styles.explainer}>
              {preferenceError && (
                <Text accessibilityRole="alert" style={styles.caption}>
                  {preferenceError}
                </Text>
              )}
              {rows.length > 0 && metric === "artworks" && (
                <View>
                  <Text style={styles.explanation}>
                    Each artwork counts once. Extra photos and encounters don’t add to the total.
                  </Text>
                </View>
              )}
            </View>
          ) : undefined
        }
      />
      {participationOpen && <LeaderboardParticipation onDismiss={() => setParticipationOpen(false)} />}
    </>
  );
}

function rankingRowStyle(index: number, count: number) {
  return [styles.row, index === 0 && styles.first, index === count - 1 && styles.last];
}

function LeaderboardSkeleton() {
  const { fontScale } = useWindowDimensions();
  const count = 6;
  return (
    <LoadingSkeleton label="Opening leaderboard…">
      {Array.from({ length: count }, (_, index) => (
        <View key={index} style={rankingRowStyle(index, count)}>
          <View style={{ minWidth: 25 * fontScale }}>
            <Ghost width={12} />
          </View>
          <Ghost width={36} height={36} round />
          <View style={{ flex: 1 }}>
            <Ghost width={index % 2 ? "44%" : "58%"} height={16} />
          </View>
          <Ghost width={24} height={19} />
        </View>
      ))}
    </LoadingSkeleton>
  );
}

function LeaderboardSignIn() {
  const account = useAccount();
  return <SignInActions state={account} />;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Gallery.groupedBackground },
  filters: { paddingHorizontal: Spacing.three, paddingTop: Spacing.two },
  filterRow: {
    marginBottom: Spacing.two,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: Spacing.two,
    marginTop: Spacing.two,
  },
  caption: { fontSize: 13, lineHeight: 18, color: Gallery.muted },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 60,
    paddingVertical: 7,
    marginHorizontal: Spacing.three,
    paddingHorizontal: Spacing.compact,
    backgroundColor: Gallery.surface,
    borderBottomWidth: 0.5,
    borderBottomColor: Gallery.separator,
  },
  first: PanelCorners.first,
  last: { ...PanelCorners.last, borderBottomWidth: 0 },
  noSeparator: { borderBottomWidth: 0 },
  ownRow: { backgroundColor: Gallery.highlight, borderBottomWidth: 0 },
  rank: {
    minWidth: 25,
    fontSize: 14,
    color: Gallery.muted,
    fontVariant: ["tabular-nums"],
  },
  ownRank: {
    color: Gallery.surface,
    backgroundColor: Gallery.ink,
    textAlign: "center",
    paddingVertical: 4,
  },
  nameRow: { flex: 1, flexDirection: "row", alignItems: "baseline", gap: Spacing.two },
  name: { flexShrink: 1, fontSize: 16, lineHeight: 22, fontWeight: "600", color: Gallery.ink },
  score: {
    fontSize: 19,
    lineHeight: 25,
    fontWeight: "600",
    color: Gallery.ink,
    fontVariant: ["tabular-nums"],
    letterSpacing: -0.5,
  },
  explainer: { paddingHorizontal: 20, paddingTop: 10, gap: 0 },
  explanation: { color: Gallery.muted, fontSize: 13, lineHeight: 18 },
});
