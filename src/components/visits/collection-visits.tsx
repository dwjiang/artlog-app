import { router } from "expo-router";
import { useState, type ReactElement, type Ref } from "react";
import { StyleSheet, View } from "react-native";

import { TabActions } from "@/components/collection/collection-tabs";
import { GalleryButton } from "@/components/collection/gallery-button";
import { SearchEmptyState } from "@/components/empty-state";
import { CollectionEmptyState } from "@/components/guest/collection-empty-state";
import { ListSkeleton } from "@/components/loading-skeleton";
import type { PaneRoom } from "@/components/pane-scroll";
import { SearchField } from "@/components/search-field";
import { Gallery, PanelCorners, Spacing } from "@/constants/theme";
import { searchTerm } from "@/lib/journal/query";
import { searchVisitSummaries, type VisitSummary } from "@/lib/journal/visit-summaries";
import { useSafeAreaBleed } from "@/lib/ui/safe-area";
import { LIMITS } from "@/shared/journal/limits";

import { VisitTimeline } from "./visit-timeline";
import { VisitMessage, VisitPrivacyNote } from "./visit-ui";

export function CollectionVisits({
  owner,
  visits,
  header,
  controls,
  paneRef,
  loading,
  error,
  onRetry,
}: {
  owner: string;
  visits: VisitSummary[];
  header?: ReactElement;
  /** Draws the pane switch with this pane's own action beside it. */
  controls?: (action?: ReactElement) => ReactElement;
  paneRef?: Ref<PaneRoom>;
  loading: boolean;
  error?: Error;
  onRetry: () => void;
}) {
  const sheet = useSafeAreaBleed(styles.sheet);
  const [search, setSearch] = useState("");
  const [loaded, setLoaded] = useState<{ owner: string; visits: VisitSummary[] }>();
  if (!loading && !error && (loaded?.owner !== owner || loaded.visits !== visits)) {
    setLoaded({ owner, visits });
  }
  const available = loading || error ? (loaded?.owner === owner ? loaded.visits : []) : visits;
  const shown = searchVisitSummaries(available, search);
  const top = (action?: ReactElement, field?: ReactElement) => (
    <>
      {controls?.(action) ?? action}
      <View style={[sheet.style, sheet.contentContainerStyle]}>{field}</View>
    </>
  );
  if (!loading && !error && visits.length === 0 && !search.trim()) {
    return (
      <VisitTimeline
        visits={[]}
        header={header}
        controls={top()}
        paneRef={paneRef}
        footer={<CollectionEmptyState kind="visits" />}
        empty
      />
    );
  }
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
        onClear={() => setSearch("")}
      />
    );
  }
  const showContent = !message || ((loading || !!error) && available.length > 0);
  // Keep the native scroll view, header, and controls mounted across loads, including the empty state above.
  return (
    <VisitTimeline
      visits={showContent ? shown : []}
      header={header}
      controls={top(
        <TabActions>
          <GalleryButton
            label="Add Visit"
            icon="plus"
            variant="filled"
            tone="highlight"
            size="compact"
            onPress={() => router.push("/visit-add")}
          />
        </TabActions>,
        <SearchField value={search} label="Search your visits" showLabel={false} onChange={setSearch} />,
      )}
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

const styles = StyleSheet.create({
  // The white page the visits sit on, rising to rounded corners under the pane switch.
  sheet: {
    ...PanelCorners.first,
    backgroundColor: Gallery.paper,
    paddingHorizontal: Spacing.content,
    paddingTop: Spacing.three,
    paddingBottom: 10,
  },
});
