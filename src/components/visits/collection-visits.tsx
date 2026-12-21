import { router } from "expo-router";
import { useState, type ReactElement, type Ref } from "react";
import { View, useWindowDimensions } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { SearchEmptyState } from "@/components/empty-state";
import { CollectionEmptyState } from "@/components/guest/collection-empty-state";
import { ListSkeleton } from "@/components/loading-skeleton";
import type { PaneRoom } from "@/components/pane-scroll";
import { SearchField } from "@/components/search-field";
import { Gallery } from "@/constants/theme";
import { searchTerm } from "@/lib/journal/query";
import { searchVisitSummaries, type VisitSummary } from "@/lib/journal/visit-summaries";
import { LIMITS } from "@/shared/journal/limits";

import { VisitTimeline } from "./visit-timeline";
import { VisitMessage, VisitPrivacyNote } from "./visit-ui";

export function CollectionVisits({
  owner,
  visits,
  search,
  header,
  collectionControls,
  paneRef,
  loading,
  error,
  clearSearch,
  onSearchChange,
  onRetry,
}: {
  owner: string;
  visits: VisitSummary[];
  search: string;
  header?: ReactElement;
  collectionControls?: ReactElement;
  paneRef?: Ref<PaneRoom>;
  loading: boolean;
  error?: Error;
  clearSearch: () => void;
  onSearchChange: (value: string) => void;
  onRetry: () => void;
}) {
  const { width, fontScale } = useWindowDimensions();
  const stacked = fontScale >= 1.5 || width < 340 * fontScale;
  const [loaded, setLoaded] = useState<{ owner: string; visits: VisitSummary[] }>();
  if (!loading && !error && (loaded?.owner !== owner || loaded.visits !== visits)) {
    setLoaded({ owner, visits });
  }
  const available = loading || error ? (loaded?.owner === owner ? loaded.visits : []) : visits;
  const shown = searchVisitSummaries(available, search);
  if (!loading && !error && visits.length === 0 && !search.trim()) {
    return (
      <VisitTimeline
        visits={[]}
        header={header}
        controls={collectionControls}
        paneRef={paneRef}
        footer={<CollectionEmptyState kind="visits" />}
        empty
      />
    );
  }
  const controls = (
    <View style={{ backgroundColor: Gallery.paper }}>
      {collectionControls}
      <View
        style={{
          flexDirection: stacked ? "column" : "row",
          alignItems: stacked ? "stretch" : "center",
          gap: 9,
          paddingHorizontal: 17,
          paddingTop: 14,
          paddingBottom: 10,
        }}
      >
        <SearchField
          value={search}
          label="Search your visits"
          variant="capsule"
          showLabel={false}
          onChange={onSearchChange}
          onClear={clearSearch}
          style={stacked ? undefined : { flex: 1 }}
        />
        <GalleryButton
          label="Add Visit"
          icon="plus"
          variant="filled"
          tone="highlight"
          size="compact"
          fullWidth={stacked}
          onPress={() => router.push("/visit-add")}
        />
      </View>
    </View>
  );
  let message: ReactElement | undefined;
  if (error) {
    message = (
      <VisitMessage action="Try again" onAction={onRetry}>
        Your visits could not load. Try again.
      </VisitMessage>
    );
  }
  // `loading` also covers the venue metadata read, so visits never render without their places.
  else if (loading) {
    message = <ListSkeleton label="Loading your visits…" rows={3} />;
  } else if (shown.length === 0) {
    message = (
      <SearchEmptyState
        title="No visits found."
        detail={
          searchTerm(search) === null ? `Use up to ${LIMITS.searchMax} characters.` : "Try a museum, city, or date."
        }
        onClear={clearSearch}
      />
    );
  }
  const showContent = !message || ((loading || !!error) && available.length > 0);
  // Keep the native scroll view, header, and controls mounted across loads, including the empty state above.
  return (
    <VisitTimeline
      visits={showContent ? shown : []}
      header={header}
      controls={controls}
      paneRef={paneRef}
      empty={!showContent}
      footer={
        <>
          {message}
          <VisitPrivacyNote />
        </>
      }
    />
  );
}
