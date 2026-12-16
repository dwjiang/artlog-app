import { eq } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { useEffect } from "react";

import { db } from "@/db/client";
import { settings, type Visit } from "@/db/schema";
import { reportError } from "@/lib/observability";

export const seenVisitsKey = (owner: string) => `seenVisits:${owner}`;

/** The stored value is a JSON array of visit ids; anything unreadable counts as nothing seen. */
export function parseSeenVisits(value: string | undefined): string[] {
  try {
    const parsed: unknown = JSON.parse(value ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function selectSeenVisits(owner: string) {
  return db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, seenVisitsKey(owner)));
}

/** Visits opened since they closed; a closed visit outside this set is shown as new. */
export function useSeenVisits(owner: string): Set<string> {
  const rows = useLiveQuery(selectSeenVisits(owner), [owner]);
  useEffect(() => {
    if (rows.error) reportError(rows.error, "journal.seen-visits.load");
  }, [rows.error]);
  return new Set(parseSeenVisits(rows.data[0]?.value));
}

/** Never throws: a missed badge must not fail the save or the screen that marks it. */
export function markVisitSeen(localId: string, owner: string): void {
  markVisitsSeen([localId], owner);
}

/** Never throws, like `markVisitSeen`; one write for all of them. */
export function markVisitsSeen(localIds: readonly string[], owner: string): void {
  try {
    const current = parseSeenVisits(
      db
        .select({ value: settings.value })
        .from(settings)
        .where(eq(settings.key, seenVisitsKey(owner)))
        .get()?.value,
    );
    const added = [...new Set(localIds)].filter((localId) => !current.includes(localId));
    if (added.length === 0) return;
    const value = JSON.stringify([...current, ...added]);
    db.insert(settings)
      .values({ key: seenVisitsKey(owner), value })
      .onConflictDoUpdate({ target: settings.key, set: { value } })
      .run();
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
