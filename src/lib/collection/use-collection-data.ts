import { useEffect } from "react";

import { selectArtworkEncounters, selectAllArtworkPhotos } from "@/db/repos/artwork-album";
import { listDeletedSaveIds, listSavedWorks } from "@/db/repos/saved-works";
import { listVisits } from "@/db/repos/visits";
import { useLiveQuery } from "@/db/use-live-query";
import { useLocalOwner } from "@/lib/account/owner-store";
import { useVenueMetadata } from "@/lib/journal/use-venue-metadata";
import { visitSummaries } from "@/lib/journal/visit-summaries";
import { reportError } from "@/lib/observability";

import { useRemovedWorkIds } from "./pending-removals";
import { linkedVisitSearchTerms } from "./search";

export function useCollectionData() {
  const owner = useLocalOwner();
  const encounters = useLiveQuery(selectArtworkEncounters(owner), [owner]);
  const photos = useLiveQuery(selectAllArtworkPhotos(owner), [owner]);
  const removedIds = useRemovedWorkIds(owner);
  const worksQuery = useLiveQuery(listSavedWorks(owner), [owner]);
  const deletedQuery = useLiveQuery(listDeletedSaveIds(owner), [owner]);
  const visitsQuery = useLiveQuery(listVisits(owner), [owner]);
  const deletedIds = deletedQuery.data.filter((row) => row.owner === owner).map((row) => row.localId);
  const hiddenIds = [...new Set([...deletedIds, ...removedIds])];
  const hidden = new Set(hiddenIds);
  const rows = worksQuery.data.filter((row) => row.owner === owner && !hidden.has(row.localId));
  const visits = visitsQuery.data.filter((row) => row.owner === owner);
  const { metadata, ready } = useVenueMetadata(
    [...visits.map((row) => row.venueId), ...rows.flatMap((row) => (row.venueId ? [row.venueId] : []))],
    owner,
  );
  const visitTerms = linkedVisitSearchTerms(owner, encounters.data, visits, metadata);
  const photosBySave = Map.groupBy(
    photos.data.filter((photo) => photo.owner === owner),
    (photo) => photo.savedLocalId,
  );
  const encountersBySave = Map.groupBy(
    encounters.data.filter((encounter) => encounter.owner === owner),
    (encounter) => encounter.savedLocalId,
  );
  const works = rows.map((row) => ({
    ...row,
    photoCount: photosBySave.get(row.localId)?.length ?? 0,
    visitCount: encountersBySave.get(row.localId)?.length ?? 0,
    city: row.venueId ? metadata.get(row.venueId)?.city : undefined,
    visitSearchTerms: visitTerms.get(row.localId),
  }));
  const error = worksQuery.error ?? deletedQuery.error ?? visitsQuery.error ?? encounters.error ?? photos.error;
  useEffect(() => {
    if (error) reportError(error, "collection.load");
  }, [error]);
  return {
    owner,
    works,
    hiddenIds,
    visits: visitSummaries(visits, works, metadata, owner, encounters.data),
    loading:
      !error
      && (!worksQuery.updatedAt
        || !deletedQuery.updatedAt
        || !visitsQuery.updatedAt
        || !encounters.updatedAt
        || !photos.updatedAt
        || !ready),
    error,
  };
}
