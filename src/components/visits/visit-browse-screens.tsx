import { router, useLocalSearchParams } from "expo-router";
import { View } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { SavedWorkImage } from "@/components/collection/saved-work-image";
import { EmptyState, EmptySymbol } from "@/components/empty-state";
import { MotionPressable } from "@/components/motion-pressable";
import { SafeAreaFlatList } from "@/components/safe-area-scroll";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery } from "@/constants/theme";
import { useScrollTitle } from "@/hooks/use-scroll-title";
import { formatVisitDate } from "@/lib/journal/history";
import { useVisits } from "@/lib/journal/use-visits";
import { visitsAtPlace } from "@/lib/journal/visit-summaries";

import { VisitMessage, VisitPage } from "./visit-ui";

export function VisitPlaceScreen() {
  const { placeKey, name, venueId } = useLocalSearchParams<{
    placeKey: string;
    name: string;
    venueId?: string;
  }>();
  const { visits, loading, error } = useVisits();
  const matches = visitsAtPlace(visits, placeKey).filter((visit) => !venueId || visit.venueId === venueId);
  // Museum names outgrow a one-line large title, so the name wraps in the page and moves to the bar on scroll.
  const title = name || matches[0]?.venueName || "Visits by Museum";
  const location = matches[0]?.location;
  const { onHeadingLayout, onScroll } = useScrollTitle(title);
  return (
    <>
      {error || loading ? (
        <VisitPage scrollEnabled={!!error}>
          <VisitMessage
            loading={loading && !error}
            skeleton="list"
            action="Back to Collection"
            onAction={() => router.back()}
          >
            {error ? "Visits could not load." : "Loading visits…"}
          </VisitMessage>
        </VisitPage>
      ) : matches.length === 0 ? (
        <VisitPage bounces={false}>
          <EmptyState
            inset={false}
            title="No visits here yet."
            detail="Your saved visits to this place will appear here."
            visual={<EmptySymbol name="building.columns" />}
          >
            <GalleryButton label="Back to Collection" fullWidth onPress={() => router.back()} />
          </EmptyState>
        </VisitPage>
      ) : (
        <SafeAreaFlatList
          data={matches}
          keyExtractor={(visit) => visit.localId}
          contentInsetAdjustmentBehavior="automatic"
          onScroll={onScroll}
          contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 20, gap: 20 }}
          ListHeaderComponent={
            // The header starts at the content's top edge, so the heading's layout is in scroll-content coordinates.
            <View style={{ gap: 12, paddingTop: 20 }}>
              <Text variant="pageTitle" accessibilityRole="header" onLayout={onHeadingLayout}>
                {title}
              </Text>
              {!!location && location !== title && <Text style={{ color: Gallery.muted }}>{location}</Text>}
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  paddingTop: 20,
                }}
              >
                <Text variant="section">Your visits</Text>
                <Text style={{ color: Gallery.muted }}>{matches.length}</Text>
              </View>
            </View>
          }
          renderItem={({ item: visit }) => (
            <MotionPressable
              accessibilityRole="button"
              accessibilityLabel={`View visit on ${formatVisitDate(visit.visitedOn)}`}
              onPress={() =>
                router.push({
                  pathname: "/journal/[visitId]",
                  params: { visitId: visit.localId },
                })
              }
              style={{ gap: 12 }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontWeight: "600" }}>{formatVisitDate(visit.visitedOn)}</Text>
                  <Text style={{ color: Gallery.muted, fontSize: 13 }}>
                    {visit.works.length} {visit.works.length === 1 ? "artwork" : "artworks"}
                  </Text>
                </View>
                <Text style={{ color: Gallery.accent }}>View visit →</Text>
              </View>
              {visit.works[0] && (
                <SavedWorkImage
                  path={visit.works[0].cropPath}
                  title={visit.works[0].title}
                  contain
                  style={{ width: "100%", height: 220 }}
                />
              )}
            </MotionPressable>
          )}
          ListFooterComponent={
            <GalleryButton
              label="Add another visit"
              icon="plus"
              variant="outlined"
              fullWidth
              onPress={() =>
                router.push({
                  pathname: "/visit-create",
                  params: { venueId: matches[0].venueId },
                })
              }
            />
          }
        />
      )}
    </>
  );
}
