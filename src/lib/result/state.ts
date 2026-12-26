import type { FunctionReturnType } from "convex/server";

import { errorMessage } from "@/lib/network-error";

import type { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { ConfirmedSource, DocentSentence, DocentStatus, FactChip } from "../../../convex/lib/validators";

export type ScanResult = FunctionReturnType<typeof api.scans.get>;
export type ResultCandidate = NonNullable<NonNullable<ScanResult>["best"]>;
export type ConfirmedResult = NonNullable<NonNullable<ScanResult>["confirmed"]>;
export type ResultKind = "loading" | "confident" | "soft" | "unidentified" | "confirmed" | "unsupported" | "failed";

export type ResultViewState = {
  kind: ResultKind;
  /** The work the card names; absent on an unidentified or confirmed card. */
  primary?: ResultCandidate;
  /** The owner's own details for a work the index couldn't name; set only on a confirmed card. */
  confirmed?: ConfirmedResult;
  /** Where the owner named the catalogue work this card shows, when recognition didn't. */
  linked?: ConfirmedSource;
  /** The owner chose the named work from the other matches; it stays a soft match for saving. */
  picked?: boolean;
  runnerUps: ResultCandidate[];
  docent?: DocentSentence[];
  docentStatus?: DocentStatus;
  factSheet?: FactChip[];
  editable: boolean;
  error?: string;
};

export function selectResultCandidates(
  result: Pick<NonNullable<ScanResult>, "best" | "runnerUps" | "outcome">,
  chosenObjectId?: Id<"objects">,
) {
  const candidates = [...(result.best ? [result.best] : []), ...(result.runnerUps ?? [])];
  const chosen = candidates.find((candidate) => candidate.objectId === chosenObjectId);
  // A miss keeps its low-probability best among the suggestions rather than naming it.
  const primary = chosen ?? (result.outcome === "miss" ? undefined : result.best);
  return {
    primary,
    runnerUps: candidates.filter((candidate) => candidate.objectId !== primary?.objectId),
  };
}

/** `identifyStalled`: the scan has stayed pending past the identify stall limit while online (useIdentifyStalled). */
export function toResultViewState(
  scan: ScanResult | Error | undefined,
  selectedObjectId?: Id<"objects">,
  identifyStalled = false,
): ResultViewState {
  const blank = (kind: ResultKind, error?: string) => ({ kind, runnerUps: [], editable: false, error });
  if (scan === undefined) return blank("loading");
  if (scan instanceof Error) return blank("failed", errorMessage(scan));
  if (scan === null) return blank("failed", "scan_not_found");
  if (scan.status === "pending") return blank(identifyStalled ? "failed" : "loading");
  if (scan.confirmed) {
    return {
      kind: "confirmed",
      confirmed: scan.confirmed,
      runnerUps: [],
      editable: true,
      docent: scan.docent,
      docentStatus: scan.docentStatus,
      factSheet: scan.factSheet,
    };
  }
  if (!scan.linked && scan.status === "unsupported_version") return blank("unsupported", scan.error);
  if (!scan.linked && scan.status === "failed") return blank("failed", scan.error);

  const chosenObjectId = scan.linked ? undefined : selectedObjectId;
  const { primary, runnerUps } = selectResultCandidates(scan, chosenObjectId);
  const picked = !!primary && primary.objectId === chosenObjectId;
  const kind: ResultKind = !primary
    ? "unidentified"
    : picked || primary.identityStatus === "tentative" || scan.outcome !== "confident"
      ? "soft"
      : "confident";
  return {
    kind,
    primary,
    runnerUps,
    ...(picked ? { picked } : {}),
    linked: scan.linked?.source,
    editable: true,
    ...(kind === "confident"
      ? {
          docent: scan.docent,
          docentStatus: scan.docentStatus,
          factSheet: scan.factSheet,
        }
      : {}),
  };
}
