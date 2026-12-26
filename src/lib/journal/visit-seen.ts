import { eq } from "drizzle-orm";

import { db } from "@/db/client";
import { readSetting, writeSetting } from "@/db/repos/settings";
import { settings, type Visit } from "@/db/schema";
import { useLiveQuery } from "@/db/use-live-query";
import { useReportError } from "@/hooks/use-report-error";
import { reportError } from "@/lib/observability";

import { parseIdList } from "./not-a-visit";

/** The closed visits that no longer count as new, as a JSON array of visit ids. */
export const seenVisitsKey = (owner: string) => `seenVisits:${owner}`;

export function selectSeenVisits(owner: string) {
  return db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, seenVisitsKey(owner)));
}

/** Visits opened since they closed; a closed visit outside this set is shown as new. */
export function useSeenVisits(owner: string): Set<string> {
  const rows = useLiveQuery(selectSeenVisits(owner), [owner]);
  useReportError(rows.error, "journal.seen-visits.load");
  return new Set(parseIdList(rows.data[0]?.value));
}

/** Never throws: a missed badge must not fail the save or the screen that marks it. */
export function markVisitSeen(localId: string, owner: string): void {
  markVisitsSeen([localId], owner);
}

/** Never throws, like `markVisitSeen`; one write for all of them. */
export function markVisitsSeen(localIds: readonly string[], owner: string): void {
  try {
    const current = parseIdList(readSetting(seenVisitsKey(owner)));
    const added = [...new Set(localIds)].filter((localId) => !current.includes(localId));
    if (added.length === 0) return;
    writeSetting(seenVisitsKey(owner), JSON.stringify([...current, ...added]));
  } catch (cause) {
    reportError(cause, "journal.seen-visits.save");
  }
}

/**
 * Open visits and manually added ones are never "new"; only a visit that ended on this device and has not been opened
 * since. Visits that were never open here are marked seen as they gain an end, including ones the server sends ended.
 */
export function isVisitNew(visit: Pick<Visit, "localId" | "endedAt">, seen: Set<string>): boolean {
  return visit.endedAt !== null && !seen.has(visit.localId);
}
