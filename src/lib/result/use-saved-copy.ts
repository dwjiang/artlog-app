import { listSavedWorks } from "@/db/repos/saved-works";
import type { SavedWork } from "@/db/schema";
import { useLiveQuery } from "@/db/use-live-query";
import { useReportError } from "@/hooks/use-report-error";
import { useLocalOwner } from "@/lib/account/owner-store";

import { savedCopyOf } from "./save";
import { buildSnapshot, type SnapshotDraft } from "./snapshot";
import type { ResultViewState } from "./state";

/** The work already in this person's collection that saving the card's `draft` would add its photo to. */
export function useSavedCopy(view: ResultViewState, draft: SnapshotDraft): SavedWork | undefined {
  const owner = useLocalOwner();
  const { data, error } = useLiveQuery(listSavedWorks(owner), [owner]);
  useReportError(error, "result.saved_copy");
  return savedCopyOf(
    data.filter((work) => work.owner === owner),
    view,
    buildSnapshot(draft, view).snapshot,
  );
}
