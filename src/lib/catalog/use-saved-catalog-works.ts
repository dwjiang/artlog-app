import { useMemo } from "react";

import { listSavedWorks } from "@/db/repos/saved-works";
import type { SavedWork } from "@/db/schema";
import { useLiveQuery } from "@/db/use-live-query";
import { useReportError } from "@/hooks/use-report-error";
import { useLocalOwner } from "@/lib/account/owner-store";

/** This iPhone's newest save of each catalog artwork, keyed by artwork. */
export function useSavedCatalogWorks(): Map<string, SavedWork> {
  const owner = useLocalOwner();
  const { data, error } = useLiveQuery(listSavedWorks(owner), [owner]);
  useReportError(error, "catalog.saved_works");
  return useMemo(() => {
    const saved = new Map<string, SavedWork>();
    for (const work of data) {
      if (work.owner === owner && work.artworkId && !saved.has(work.artworkId)) saved.set(work.artworkId, work);
    }
    return saved;
  }, [data, owner]);
}
