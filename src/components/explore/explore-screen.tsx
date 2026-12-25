import { Image } from "expo-image";
import { Stack, useRouter } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import { useState } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";

import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { StateScreen } from "@/components/social/social-state";
import { TabPageTitle } from "@/components/tab-page-title";
import { ThemedText as Text } from "@/components/themed-text";
import { TabTitles } from "@/constants/tabs";
import { Gallery, GroupedPanel, PanelLayout, Spacing, Typography } from "@/constants/theme";
import { defaultTiming, timingLabel, type ExhibitionTiming } from "@/lib/explore/exhibition-timing";
import { cityExhibitions, friendPicks, nearbyMuseums } from "@/lib/explore/lists";
import { museumById, useExplore } from "@/lib/explore/use-explore";
import { useDeviceStatus } from "@/lib/use-device-ready";

import { CityMenu } from "./city-menu";
import { EXHIBITION_CARD_WIDTH, ExhibitionCard } from "./exhibition-card";
import { ExhibitionRow } from "./exhibition-row";
import { NoExhibitions } from "./explore-empty";
import { ExploreSectionHeading, ExploreShelf } from "./explore-section";
import { ExploreStateMessage } from "./explore-state";
import { MUSEUM_TILE_WIDTH, MuseumTile } from "./museum-tile";
import { TimingMenuHeading } from "./timing-menu";

const FRIEND_PICKS_SHOWN = 3;

export function ExploreScreen() {
  const router = useRouter();
  const focused = useIsFocused();
  const { status: deviceStatus } = useDeviceStatus();
  // Tabs mount at launch, and the server answers one connection's reads in turn. Home's first reads go out with the
  // device check, so behind another tab this waits for that check. Once started, it never stops.
  const [started, setStarted] = useState(false);
  if (!started && (focused || deviceStatus !== "pending")) setStarted(true);
  const explore = useExplore({ enabled: started });
  const [chosenTiming, setTiming] = useState<ExhibitionTiming>();
  const { data } = explore;
  if (!data) {
    return (
      <StateScreen>
        <TabPageTitle>{TabTitles["(explore)"]}</TabPageTitle>
        <ExploreStateMessage view={explore} />
      </StateScreen>
    );
  }
  const timing = chosenTiming ?? defaultTiming(data.exhibitions, data.today);
  const museums = nearbyMuseums(data);
  const shows = cityExhibitions(data, timing);
  const friendsRoom = shows.some((exhibition) => exhibition.friends.length > 0);
  const picks = friendPicks(data).slice(0, FRIEND_PICKS_SHOWN);
  return (
    <>
      <CityMenu city={data.city} cities={data.cities} following={data.following} home={data.home} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          icon="map"
          accessibilityLabel="Map"
          tintColor={Gallery.ink}
          onPress={() => router.push("/explore-map")}
        />
        <Stack.Toolbar.Button
          icon="bookmark"
          accessibilityLabel="Want to see"
          tintColor={Gallery.ink}
          onPress={() => router.push("/want-to-see")}
        />
      </Stack.Toolbar>
      <SafeAreaScrollView
        style={styles.root}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.content}
      >
        <TabPageTitle>{TabTitles["(explore)"]}</TabPageTitle>
        <View style={styles.sections}>
          {data.following && data.home && !data.nearby && (
            <ElsewhereNote home={data.home} city={data.city.name} distance={museums[0]?.distance} />
          )}
          <View style={styles.section}>
            <ExploreSectionHeading
              title={timingLabel(timing)}
              heading={<TimingMenuHeading value={timing} onChange={setTiming} />}
              onSeeAll={() => router.push({ pathname: "/exhibitions", params: { timing } })}
            />
            {shows.length > 0 ? (
              // Keyed by timing so a new choice starts at its first show. A country lists over a thousand, so cards are
              // drawn as the row scrolls to them.
              <ExploreShelf
                key={timing}
                testID="exhibition-shelf"
                itemWidth={EXHIBITION_CARD_WIDTH}
                data={shows}
                keyExtractor={(exhibition) => exhibition.id}
                renderItem={({ item }) => (
                  <ExhibitionCard
                    exhibition={item}
                    museum={museumById(data, item.museumId)}
                    today={data.today}
                    friendsRoom={friendsRoom}
                  />
                )}
              />
            ) : (
              <NoExhibitions data={data} timing={timing} onChange={setTiming} />
            )}
          </View>
          {picks.length > 0 && (
            <View style={styles.section}>
              <ExploreSectionHeading title="Friends want to see" onSeeAll={() => router.push("/friends-want-to-see")} />
              <View style={styles.picks}>
                {picks.map((exhibition, index) => (
                  <ExhibitionRow
                    key={exhibition.id}
                    exhibition={exhibition}
                    today={data.today}
                    first={index === 0}
                    last={index === picks.length - 1}
                  />
                ))}
              </View>
            </View>
          )}
          {museums.length > 0 && (
            <View style={styles.section}>
              <ExploreSectionHeading
                title={data.nearby ? "Museums near you" : "Museums"}
                onSeeAll={() => router.push("/museums")}
              />
              {/* A country lists thousands of museums, so tiles are drawn as the row scrolls to them. */}
              <ExploreShelf
                testID="museum-row"
                itemWidth={MUSEUM_TILE_WIDTH}
                data={museums}
                keyExtractor={(museum) => museum.id}
                renderItem={({ item }) => <MuseumTile data={data} museum={item} />}
              />
            </View>
          )}
        </View>
      </SafeAreaScrollView>
    </>
  );
}

/** Says why Explore opened a city other than the phone's own. */
function ElsewhereNote({ home, city, distance }: { home: string; city: string; distance?: string }) {
  const { fontScale } = useWindowDimensions();
  return (
    <View style={styles.note}>
      <Image
        source="sf:mappin"
        tintColor={Gallery.muted}
        accessible={false}
        style={{ width: 15 * fontScale, height: 15 * fontScale, marginTop: 3 * fontScale }}
      />
      <Text style={styles.noteText}>
        {`Nothing listed in ${home} yet. Showing ${city}${distance ? `, ${distance} away` : ""}.`}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Gallery.groupedBackground },
  content: { paddingBottom: Spacing.five },
  sections: { gap: Spacing.three },
  section: { gap: Spacing.two },
  picks: { paddingHorizontal: PanelLayout.paddingHorizontal },
  note: { flexDirection: "row", ...GroupedPanel, gap: Spacing.two, marginHorizontal: PanelLayout.paddingHorizontal },
  noteText: { ...Typography.secondary, color: Gallery.muted, flexShrink: 1 },
});
