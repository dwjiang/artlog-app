import { MAX_IDENTIFY_ATTEMPTS } from "@/db/repos/pending-scans";
import type { PendingScan } from "@/db/schema";

import type { Id } from "../../../convex/_generated/dataModel";

/** Where a capture still on this phone stands, which decides what its local result screen shows or opens. */
export type LocalScanStage =
  | { kind: "label" }
  | { kind: "waiting"; status: "queued" | "identifying" }
  | { kind: "failed" }
  /** The server answered: identified, or unsupported_version, whose scan stays for the updated app. */
  | { kind: "answered"; scanId: Id<"scans"> };

export function localScanStage(
  row: Pick<PendingScan, "status" | "scanId" | "attempts">,
  { labelCapture }: { labelCapture: boolean },
): LocalScanStage {
  if (labelCapture) return { kind: "label" };
  if (row.status === "queued" || row.status === "identifying") return { kind: "waiting", status: row.status };
  // A failed row reaches MAX_IDENTIFY_ATTEMPTS only by running out of retries, which never write a scanId, so one it
  // still carries belongs to an earlier attempt rather than a server answer.
  if (row.scanId && (row.status === "identified" || row.attempts < MAX_IDENTIFY_ATTEMPTS)) {
    return { kind: "answered", scanId: row.scanId };
  }
  if (row.status === "failed") return { kind: "failed" };
  // `markIdentified` always writes the scanId, so an identified row without one has nothing to open yet.
  return { kind: "waiting", status: "identifying" };
}
