import { useQueries, type RequestForQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useMemo } from "react";

import { listSavedArtworkIds } from "@/db/repos/saved-works";
import { useLiveQuery } from "@/db/use-live-query";
import { useCurrentMinute } from "@/hooks/use-current-minute";
import { useReportError } from "@/hooks/use-report-error";
import { useLocalOwner } from "@/lib/account/owner-store";
import { useDeviceReady } from "@/lib/use-device-ready";
import { calendarDate } from "@/shared/journal/limits";

import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";

export type MuseumPick = FunctionReturnType<typeof api.museumPicks.forVenue>[number];

function usePicksQuery(venueId: string | undefined, artworkId?: string) {
  const ready = useDeviceReady();
  const day = calendarDate(useCurrentMinute(), Intl.DateTimeFormat().resolvedOptions().timeZone);
  const queries = useMemo(
    (): RequestForQueries =>
      ready && venueId
        ? {
            picks: {
              query: api.museumPicks.forVenue,
              args: { venueId, day, ...(artworkId ? { artworkId: artworkId as Id<"artworks"> } : {}) },
            },
          }
        : {},
    [ready, venueId, day, artworkId],
  );
  const { picks }: { picks?: MuseumPick[] | Error } = useQueries(queries);
  useReportError(picks instanceof Error ? picks : undefined, "venue.picks.load");
  return {
    picks: Array.isArray(picks) ? picks : [],
    loading: !!venueId && picks === undefined,
    error: picks instanceof Error,
  };
}

/** Home's "Don't miss" for a museum, leaving out works this person already saved. Empty while loading or offline. */
export function useMuseumPicks(venueId: string | undefined): MuseumPick[] {
  const owner = useLocalOwner();
  const { picks } = usePicksQuery(venueId);
  const saved = useLiveQuery(listSavedArtworkIds(owner), [owner]);
  useReportError(saved.error, "venue.picks.saved");
  const kept = new Set(saved.data.map((row) => row.artworkId));
  return picks.filter((pick) => !kept.has(pick.artworkId));
}

export function useMuseumPick(venueId: string | undefined, artworkId: string | undefined) {
  const { picks, loading, error } = usePicksQuery(artworkId ? venueId : undefined, artworkId);
  return { pick: picks.find((candidate) => candidate.artworkId === artworkId), loading, error };
}
