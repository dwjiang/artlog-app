import type { NewVisit } from "@/db/schema";
import type { JournalVisit } from "@/shared/journal/contracts";

export function visitInput(
  visit: Pick<
    NewVisit,
    | "localId"
    | "venueId"
    | "visitedOn"
    | "timeZone"
    | "reflection"
    | "startedAt"
    | "endedAt"
    | "visibility"
    | "deletedAt"
  >,
): JournalVisit {
  return {
    visibility: visit.visibility ?? "public",
    localId: visit.localId,
    venueId: visit.venueId,
    visitedOn: visit.visitedOn,
    timeZone: visit.timeZone,
    reflection: visit.reflection ?? undefined,
    startedAt: visit.startedAt ?? undefined,
    endedAt: visit.endedAt ?? undefined,
    deletedAt: visit.deletedAt ?? undefined,
  };
}
