import { router, Stack, useLocalSearchParams } from "expo-router";
import { useRef, useState } from "react";
import { type FlatList, StyleSheet, View } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { NativeSegmentedPicker } from "@/components/collection/native-segmented-picker";
import { SearchEmptyState } from "@/components/empty-state";
import { ListSection } from "@/components/list-row";
import { ListSkeleton } from "@/components/loading-skeleton";
import { usePaneRoom, usePaneSwitch } from "@/components/pane-scroll";
import { SafeAreaFlatList } from "@/components/safe-area-scroll";
import { SearchField } from "@/components/search-field";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, Spacing } from "@/constants/theme";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { pageStatus } from "@/lib/social/cursor-pages";
import { peopleSearch } from "@/lib/social/presentation";
import type { BrowsedProfile, PublicProfile } from "@/lib/social/types";
import { useFriends } from "@/lib/social/use-friends";
import { useCursorPages, useSocialQuery } from "@/lib/social/use-social-query";
import { useSocialSession } from "@/lib/social/use-social-session";
import { useSuggestions } from "@/lib/social/use-suggestions";
import { LIMITS } from "@/shared/journal/limits";

import { api } from "../../../convex/_generated/api";
import { FriendsInvitation } from "./friends-invitation";
import { CompactFriendshipControls } from "./friendship-controls";
import { ProfileRow } from "./profile-row";
import { SocialInvitation } from "./social-invitation";
import { PageFooter, SocialGate, SocialState } from "./social-state";
import { socialStyles } from "./social-styles";
import { SuggestionList } from "./suggested-people";

const searchPage = (result: { page: BrowsedProfile[]; cursor: string | null; isDone: boolean }) => result;
const profileId = (profile: PublicProfile) => profile.profileId;

/** Friends filters the loaded friend list locally; only Explore with text searches every profile. */
type PeopleMode = "guest-invite" | "friends" | "explore-browse" | "explore-search";
function peopleMode(filter: "all" | "friends", text: string, signedOut: boolean): PeopleMode {
  if (filter === "friends") return signedOut ? "guest-invite" : "friends";
  return text.trim() ? "explore-search" : "explore-browse";
}

export function PeopleScreen() {
  const session = useSocialSession();
  const params = useLocalSearchParams<{ filter?: string }>();
  const [filter, setFilter] = useState<"all" | "friends">(params.filter === "friends" ? "friends" : "all");
  const friends = useFriends(session, session.profileId);
  const requests = useSocialQuery(api.profiles.requests, session.status === "ready" ? {} : "skip", session.key);
  const [text, setText] = useState("");
  const mode = peopleMode(filter, text, session.status === "signed-out");
  const debounced = useDebouncedValue(text, 300, "");
  const query = peopleSearch(debounced);
  const searching = mode === "explore-search" && text === debounced && !!query && !session.offline;
  const results = useCursorPages(
    api.profiles.search,
    searching ? { query: query! } : "skip",
    session.key,
    searchPage,
    profileId,
  );
  // Stays subscribed through a search and the Friends filter, so returning to Explore keeps the pages already loaded.
  const discovery = useCursorPages(
    api.profiles.discover,
    !session.offline ? {} : "skip",
    session.key,
    searchPage,
    profileId,
  );
  const emptyFriends =
    mode === "friends"
    && session.status === "ready"
    && !friends.loading
    && !friends.error
    && friends.data?.length === 0
    && !text.trim();
  const searchable = filter === "all" || session.status === "ready";
  const explore = () => {
    setText("");
    setFilter("all");
  };
  const people = searching ? results : discovery;
  const suggestions = useSuggestions(session);
  const exploring = mode === "explore-browse";
  // People already listed under Requests or Suggested are not repeated among the newest profiles.
  const listedAbove = new Set([
    ...(requests.data ?? []).map(profileId),
    ...suggestions.people.map((person) => person.profile.profileId),
  ]);
  const newest = discovery.items.filter((person) => !listedAbove.has(person.profileId));
  const changed = () => {
    friends.refresh();
    requests.refresh();
    suggestions.refresh();
  };
  // Browse pages embed the viewer's relationship per row; a row only opens its own subscription when a page lacks it.
  const relationship = (person: BrowsedProfile, refresh: () => void) =>
    person.relationship ? { data: person.relationship, refresh } : undefined;
  const rows =
    mode === "friends"
      ? (friends.data ?? []).filter(
          (person) =>
            !text.trim() || `${person.name} ${person.username}`.toLowerCase().includes(text.trim().toLowerCase()),
        )
      : mode === "explore-browse"
        ? newest
        : searching
          ? results.items
          : [];
  const listTitle =
    mode === "friends" && friends.data?.length
      ? `Your friends ${friends.data.length}`
      : exploring && newest.length > 0 && listedAbove.size > 0
        ? "New on Artlog"
        : undefined;
  const list = useRef<FlatList<BrowsedProfile>>(null);
  const room = usePaneRoom(list, { empty: rows.length === 0 });
  usePaneSwitch(filter, () => room);
  return (
    <>
      {session.status === "ready" && (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon="qrcode"
            accessibilityLabel="Share your profile"
            tintColor={Gallery.ink}
            onPress={() => router.push("/share-profile")}
          />
        </Stack.Toolbar>
      )}
      <SafeAreaFlatList
        ref={list}
        style={styles.page}
        contentContainerStyle={[
          socialStyles.content,
          room.empty && { paddingBottom: 0 },
          { minHeight: room.minHeight },
        ]}
        contentInsetAdjustmentBehavior="automatic"
        bounces={!room.empty}
        onLayout={room.onLayout}
        onScroll={room.onScroll}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        data={rows}
        keyExtractor={profileId}
        renderItem={({ item, index }) => (
          <View style={styles.inset}>
            <ProfileRow
              profile={item}
              query={text}
              first={index === 0}
              last={index === rows.length - 1}
              trailing={
                mode !== "friends" && (
                  <CompactFriendshipControls
                    onChanged={changed}
                    profileId={item.profileId}
                    session={session}
                    relationship={relationship(item, people.refresh)}
                    friend={
                      item.relationship?.state === "accepted"
                      || friends.data?.some((friend) => friend.profileId === item.profileId)
                    }
                  />
                )
              }
            />
          </View>
        )}
        ListHeaderComponent={
          <>
            <View style={styles.header}>
              <SearchField
                variant="grouped"
                label="Name or username"
                value={text}
                onChange={setText}
                onClear={() => setText("")}
                showLabel={false}
                editable={searchable}
                // The field keeps its place across filters, dimmed where Friends can't be searched yet.
                style={!searchable && styles.unavailable}
              />
              <View onLayout={room.onHeaderLayout}>
                <NativeSegmentedPicker
                  grouped
                  label="Friends filter"
                  value={filter}
                  onChange={setFilter}
                  options={[
                    { value: "all", label: "Explore" },
                    { value: "friends", label: "Friends" },
                  ]}
                />
              </View>
              {exploring && requests.error && (
                <GalleryButton label="Retry friend requests" onPress={requests.refresh} />
              )}
            </View>
            {/* Requests and the friend count below the switch belong to one filter each. */}
            {exploring && !!requests.data?.length && (
              <View style={styles.section}>
                <ListSection title="Requests">
                  {requests.data.map((person, index, all) => (
                    <ProfileRow
                      key={person.profileId}
                      profile={person}
                      first={index === 0}
                      last={index === all.length - 1}
                      trailing={
                        <CompactFriendshipControls
                          onChanged={changed}
                          profileId={person.profileId}
                          session={session}
                          relationship={relationship(person, requests.refresh)}
                          declinable
                        />
                      }
                    />
                  ))}
                </ListSection>
              </View>
            )}
            {exploring && (
              <SuggestionList
                people={suggestions.people}
                session={session}
                onDismiss={suggestions.dismiss}
                refresh={suggestions.refresh}
              />
            )}
            {/* The list's rows, skeleton, or empty state follow as FlatList parts, so this holds only their heading. */}
            <View style={styles.section}>{listTitle && <ListSection title={listTitle}>{null}</ListSection>}</View>
          </>
        }
        ListEmptyComponent={
          mode === "guest-invite" ? (
            <FriendsInvitation onExplore={explore} />
          ) : mode === "friends" ? (
            session.status !== "ready" ? (
              <SocialGate session={session} />
            ) : friends.loading && !friends.error ? (
              <View style={styles.inset}>
                <ListSkeleton card label="Opening friends…" avatar />
              </View>
            ) : friends.error ? (
              <SocialState title="Couldn’t load your friends." action="Try again" onAction={friends.refresh} />
            ) : emptyFriends ? (
              <SocialInvitation
                title={"No friends added yet."}
                detail="Search by name or username to add your first friend."
              >
                <GalleryButton label="Find friends" variant="filled" fullWidth onPress={explore} />
              </SocialInvitation>
            ) : text.trim() ? (
              <SearchEmptyState
                title="No friends found."
                detail="Try another name or username."
                onClear={() => setText("")}
              />
            ) : undefined
          ) : session.offline ? (
            <SocialState title="You’re offline." detail="Connect to find friends." icon="wifi.slash" />
          ) : mode === "explore-browse" ? (
            pageStatus(discovery) === "done" && discovery.items.length === 0 ? (
              <SocialInvitation
                title={"No public profiles yet."}
                detail="Profiles will appear here when people create them."
              >
                <GalleryButton
                  label="Scan artwork"
                  variant="filled"
                  fullWidth
                  onPress={() => {
                    router.dismissAll();
                    router.navigate("/scan");
                  }}
                />
              </SocialInvitation>
            ) : undefined
          ) : !peopleSearch(text) ? (
            <SocialState
              title="Check your search."
              icon="person.2"
              detail={`Search by name or username. Use up to ${LIMITS.searchMax} characters and 16 words.`}
            />
          ) : text !== debounced ? (
            <View style={styles.inset}>
              <ListSkeleton card label="Searching…" avatar />
            </View>
          ) : pageStatus(results) === "done" ? (
            <SearchEmptyState
              title="No friends found."
              detail="Try another name or username."
              onClear={() => setText("")}
            />
          ) : undefined
        }
        ListFooterComponent={
          searching ? (
            <PageFooter {...results} count={results.items.length} noun="friends" skeleton="card" />
          ) : mode === "explore-browse" ? (
            pageStatus(discovery) === "done" ? (
              discovery.items.length > 0 ? (
                <Text style={{ padding: 20, color: Gallery.muted, fontSize: 13 }}>Search by name or username.</Text>
              ) : undefined
            ) : (
              <PageFooter {...discovery} count={discovery.items.length} noun="friends" skeleton="card" />
            )
          ) : undefined
        }
        onEndReached={searching ? results.loadMore : mode === "explore-browse" ? discovery.loadMore : undefined}
        onEndReachedThreshold={0.4}
      />
    </>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: Gallery.groupedBackground },
  header: { paddingHorizontal: Spacing.three, paddingTop: Spacing.two, gap: Spacing.compact },
  section: { paddingHorizontal: Spacing.three, paddingTop: Spacing.four },
  inset: { paddingHorizontal: Spacing.three },
  // A disabled GalleryButton's dimming.
  unavailable: { opacity: 0.5 },
});
