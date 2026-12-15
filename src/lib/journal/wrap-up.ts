import { and, eq } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { useEffect } from "react";

import { db } from "@/db/client";
import { setSetting } from "@/db/repos/settings";
import { settings, visits } from "@/db/schema";
import { reportError } from "@/lib/observability";

/** One pending review per owner; a newer closed visit replaces an older unreviewed one. */
const wrapUpKey = (owner: string) => `wrapUpVisit:${owner}`;

/** Queued before the expired visit closes, so an interrupted close still leaves its review; it waits for the close. */
export async function markWrapUp(owner: string, localId: string): Promise<void> {
  await setSetting(wrapUpKey(owner), localId);
}

export async function clearWrapUp(owner: string, localId: string): Promise<void> {
  db.delete(settings)
    .where(and(eq(settings.key, wrapUpKey(owner)), eq(settings.value, localId)))
    .run();
}

/** The queued review's visit, once that visit has closed; never one still open, discarded or gone. */
export function usePendingWrapUp(owner: string): string | undefined {
  const key = wrapUpKey(owner);
  const pointer = useLiveQuery(db.select().from(settings).where(eq(settings.key, key)), [key]);
  const localId = pointer.data.find((row) => row.key === key)?.value;
  const visit = useLiveQuery(
    db
      .select({ localId: visits.localId, endedAt: visits.endedAt, deletedAt: visits.deletedAt })
      .from(visits)
      .where(and(eq(visits.owner, owner), eq(visits.localId, localId ?? ""))),
    [owner, localId],
  );
  const error = pointer.error ?? visit.error;
  useEffect(() => {
    if (error) reportError(error, "visit.wrap-up.load", { level: "warning" });
  }, [error]);
  const closed = visit.data.some((row) => row.localId === localId && row.endedAt !== null && row.deletedAt === null);
  return closed ? localId : undefined;
}
