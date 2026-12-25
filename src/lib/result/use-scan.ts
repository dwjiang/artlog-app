import { useQueries, type RequestForQueries } from "convex/react";
import { useNetworkState } from "expo-network";
import { useEffect, useMemo, useState } from "react";

import { getLocalOwner } from "@/lib/account/owner-store";
import { IDENTIFY_STALL_MS, type IdentifyResponse } from "@/lib/capture/stages";
import { connectionDiagnostics } from "@/lib/convex-connection";
import { hasInternetSignal } from "@/lib/network-state";
import { reportError } from "@/lib/observability";
import { reportIfStalled } from "@/lib/stall-report";
import { useDeviceReady } from "@/lib/use-device-ready";

import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { ScanResult } from "./state";

// The result shows a spinner until the scan arrives, so one that never does would otherwise go unseen.
const LOAD_STALL_MS = 10_000;

/** The live scan document; `undefined` until the device can query, an `Error` when the server refuses it. */
export function useScan(scanId: Id<"scans"> | undefined): ScanResult | Error | undefined {
  const ready = useDeviceReady();
  const query = useMemo(
    (): RequestForQueries => (ready && scanId ? { scan: { query: api.scans.get, args: { scanId } } } : {}),
    [ready, scanId],
  );
  const { scan }: { scan?: ScanResult | Error } = useQueries(query);
  useEffect(() => {
    if (scan instanceof Error) reportError(scan, "result.load_scan");
  }, [scan]);
  const online = hasInternetSignal(useNetworkState());
  // A scan the server is still identifying shows the same spinner as one that hasn't arrived.
  const waiting =
    scan === undefined
      ? "load"
      : scan && !(scan instanceof Error) && scan.status === "pending"
        ? "identify"
        : undefined;
  useEffect(() => {
    // Offline, waiting is expected.
    if (!scanId || !waiting || !online) return;
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    void reportIfStalled(
      settled,
      waiting === "load" ? "result.load_scan_stalled" : "result.scan_pending_stalled",
      waiting === "load" ? LOAD_STALL_MS : IDENTIFY_STALL_MS,
      {
        requiresNetwork: true,
        data: () => ({ device_ready: ready, ...connectionDiagnostics() }),
      },
    );
    return () => settle();
  }, [scanId, waiting, online, ready]);
  return scan;
}

let handedOff: { owner: string; answer: IdentifyResponse } | undefined;

/** Keeps the answer identification just returned for the result screen that is about to open on it. */
export function handOffAnswer(answer: IdentifyResponse): void {
  handedOff = { owner: getLocalOwner(), answer };
}

/**
 * The live scan document, standing in the answer its capture handed off until the live copy arrives. Only the opening
 * right after the capture has that answer, and only once: any later one could undo what the owner changed since.
 * `ready` holds it back until the screen has what it shows beside the answer.
 */
export function useAnsweredScan(scanId: Id<"scans">, ready: boolean): ScanResult | Error | undefined {
  const live = useScan(scanId);
  const [answer, setAnswer] = useState(() =>
    handedOff?.answer.scanId === scanId && handedOff.owner === getLocalOwner() ? handedOff.answer : undefined,
  );
  useEffect(() => {
    handedOff = undefined;
  }, []);
  if (live === undefined) return ready ? answer : undefined;
  if (answer) setAnswer(undefined);
  return live;
}

/** True once a loaded scan has stayed pending for IDENTIFY_STALL_MS while online; offline, waiting is expected. */
export function useIdentifyStalled(scan: ScanResult | Error | undefined): boolean {
  const online = hasInternetSignal(useNetworkState());
  const pending = !!scan && !(scan instanceof Error) && scan.status === "pending";
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    if (!pending || !online) return;
    const timer = setTimeout(() => setStalled(true), IDENTIFY_STALL_MS);
    return () => {
      clearTimeout(timer);
      setStalled(false);
    };
  }, [pending, online]);
  return pending && online && stalled;
}
