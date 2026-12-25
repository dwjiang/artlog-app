import { useEffect, useState } from "react";

import { reportError } from "@/lib/observability";
import { useBatchedSocialQuery } from "@/lib/social/use-social-query";
import type { Coordinate } from "@/lib/venue/resolve";
import { museumsNear, onVenueMetadataChange } from "@/lib/venue/venue-db";

import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { mergeCatalogs, type RegionCatalog } from "./catalog";
import { inBatches } from "./in-batches";

// Museums this close to the phone join its own region's lists whatever their region, so a metro's edge or a border
// doesn't hide the museum next door.
const NEARBY_RADIUS_M = 100_000;
// `exhibitions.atMuseums` reads at most this many museums at a time.
export const MUSEUM_BATCH = 20;

/**
 * While Explore browses the phone's own region, the discoverable museums of other regions within reach of the phone,
 * with their current shows. Undefined until first read; after a move the last ones stay until the new ones arrive.
 */
export function useNeighborCatalog(home: string | undefined, fix: Coordinate | undefined, asOf: number) {
  const [read, setRead] = useState<{ home: string; ids: Id<"museums">[] }>();
  useEffect(() => {
    if (!home || !fix) return;
    let current = true;
    const refresh = () => {
      museumsNear(fix, NEARBY_RADIUS_M).then(
        (museums) => {
          // Sorted so the batches, and their subscriptions, stay put until a museum enters or leaves the radius.
          const ids = museums.filter((museum) => museum.region !== home).map((museum) => museum.id);
          if (current) setRead({ home, ids: ids.sort() });
        },
        (cause: unknown) => {
          reportError(cause, "explore.nearby.museums");
          if (current) setRead({ home, ids: [] });
        },
      );
    };
    refresh();
    const unsubscribe = onVenueMetadataChange(refresh);
    return () => {
      current = false;
      unsubscribe();
    };
  }, [home, fix]);
  const ids = home && read?.home === home ? read.ids : undefined;
  const batches = inBatches(ids ?? [], MUSEUM_BATCH).map((museumIds) => ({ museumIds, asOf }));
  const result = useBatchedSocialQuery(api.exhibitions.atMuseums, batches, "explore");
  const fresh = ids && result.data ? mergeCatalogs(result.data) : undefined;
  const key = JSON.stringify([home, fresh]);
  const [held, setHeld] = useState<{ home: string; key: string; catalog: RegionCatalog }>();
  if (home && fresh && held?.key !== key) setHeld({ home, key, catalog: fresh });
  // `fresh` is a new object on every render, and Explore rebuilds its lists whenever this one changes.
  return { ...result, data: held && held.home === home ? held.catalog : undefined };
}
