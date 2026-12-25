import type { ArtworkEncounter, SavedWork, Visit } from "@/db/schema";
import { filterWorks } from "@/lib/collection/search";
import type { VenueRow } from "@/lib/venue/resolve";
import { venueLocation } from "@/lib/venue/venue-location";

import { filterVisits, groupHistoryByMonth, placeIdentity } from "./history";

export type VisitSummary = Visit & {
  city?: string | null;
  cityKey?: string | null;
  country?: string | null;
  regionKey?: string;
  regionName?: string;
  location: string;
  works: SavedWork[];
};

export function visitSummaries(
  visits: readonly Visit[],
  works: readonly SavedWork[],
  metadata: Map<string, VenueRow>,
  owner: string,
  encounters: readonly ArtworkEncounter[] = [],
): VisitSummary[] {
  const worksById = Map.groupBy(
    works.filter((row) => row.owner === owner && row.deletedAt === null),
    (row) => row.localId,
  );
  const byVisit = new Map<string, SavedWork[]>();
  for (const encounter of encounters) {
    if (encounter.owner !== owner || encounter.deletedAt !== null) continue;
    const work = worksById.get(encounter.savedLocalId)?.[0];
    if (!work) continue;
    const group = byVisit.get(encounter.visitLocalId) ?? [];
    group.push(work);
    byVisit.set(encounter.visitLocalId, group);
  }
  return groupHistoryByMonth(visits.filter((visit) => visit.owner === owner))
    .flatMap((group) => group.data)
    .map((visit) => {
      const venue = metadata.get(visit.venueId);
      const place = venue ? venueLocation(venue) : { location: "" };
      return {
        ...visit,
        city: venue?.city,
        cityKey: venue?.cityKey,
        ...place,
        works: (byVisit.get(visit.localId) ?? []).sort(
          (a, b) => b.savedAt - a.savedAt || a.localId.localeCompare(b.localId),
        ),
      };
    });
}

export function searchVisitSummaries(visits: VisitSummary[], search: string): VisitSummary[] {
  const matches = new Set(filterVisits(visits, search).map((visit) => visit.localId));
  return visits.filter((visit) => matches.has(visit.localId) || filterWorks(visit.works, search).length > 0);
}

export function visitsAtPlace(visits: VisitSummary[], key: string) {
  return visits.filter((visit) => placeIdentity(visit).key === key);
}
