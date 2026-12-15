import { EmptyCard, EmptySymbol, type EmptyAction } from "@/components/empty-state";
import { NO_EXHIBITIONS, SEE_TIMING, timingWithShows, type ExhibitionTiming } from "@/lib/explore/exhibition-timing";
import type { ExploreCatalog } from "@/lib/explore/types";

/** A section with nothing to list, set as a card so it reads as an empty result rather than a page that failed to load. */
export function ExploreEmptyCard({ title, action }: { title: string; action?: EmptyAction }) {
  return <EmptyCard title={title} action={action} visual={<EmptySymbol name="building.columns" size={44} />} />;
}

/** No shows for `timing`, offering the timing that has some. */
export function NoExhibitions({
  data,
  timing,
  onChange,
}: {
  data: ExploreCatalog;
  timing: ExhibitionTiming;
  onChange: (timing: ExhibitionTiming) => void;
}) {
  const other = timingWithShows(data.exhibitions, data.today, timing);
  return (
    <ExploreEmptyCard
      title={NO_EXHIBITIONS[timing]}
      action={other && { label: SEE_TIMING[other], onPress: () => onChange(other) }}
    />
  );
}
