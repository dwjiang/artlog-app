import { useEffect, useState } from "react";

import { reportError } from "@/lib/observability";
import { useBatchedSocialQuery, useSocialQuery } from "@/lib/social/use-social-query";
import { museumsInRegion, onVenueMetadataChange, type RegionMuseum } from "@/lib/venue/venue-db";

import { api } from "../../../convex/_generated/api";
import { inBatches } from "./in-batches";

const NO_MUSEUMS: RegionMuseum[] = [];
// `exhibitions.discoverableMuseumIds` checks at most this many museums at a time.
const CHECK_BATCH = 100;

/**
 * The museums the phone's table lists in the region, once the server has said which of them it may show. A region that
 * fits one check is asked about museum by museum. For a larger one the server names the museums the table's version
 * wrongly lists, and only those the journal wrote, which that version says nothing about, are asked about one by one.
 */
export function useCityMuseums(cityId: string | undefined) {
  const [read, setRead] = useState<{ cityId: string; museums: RegionMuseum[] }>();
  useEffect(() => {
    if (!cityId) return;
    let current = true;
    const refresh = () => {
      museumsInRegion(cityId).then(
        (museums) => {
          if (current) setRead({ cityId, museums });
        },
        (cause: unknown) => reportError(cause, "explore.city.museums"),
      );
    };
    refresh();
    const unsubscribe = onVenueMetadataChange(refresh);
    return () => {
      current = false;
      unsubscribe();
    };
  }, [cityId]);
  const candidates = read && read.cityId === cityId ? read.museums : NO_MUSEUMS;
  const changes = useSocialQuery(
    api.exhibitions.unlistedMuseumIds,
    cityId && candidates.length > CHECK_BATCH ? { region: cityId, since: candidates[0].tableVersion } : "skip",
    "explore",
  );
  // The server can't always tell from the version: the table may be too old, or the server older than this app.
  const checkAll = candidates.length <= CHECK_BATCH || changes.data === null || !!changes.error;
  const checked = checkAll ? candidates : candidates.filter((museum) => museum.fromJournal);
  const batches = cityId
    ? inBatches(checked, CHECK_BATCH).map((batch) => ({ region: cityId, museumIds: batch.map((museum) => museum.id) }))
    : [];
  const visibility = useBatchedSocialQuery(api.exhibitions.discoverableMuseumIds, batches, "explore");
  const allowed = new Set(visibility.data?.flat());
  const unlisted = changes.data && new Set(changes.data);
  return {
    ...visibility,
    museums: candidates.filter((museum) =>
      unlisted && !museum.fromJournal ? !unlisted.has(museum.id) : allowed.has(museum.id),
    ),
  };
}
