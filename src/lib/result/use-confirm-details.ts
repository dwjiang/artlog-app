import { useNetworkState } from "expo-network";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";

import { captureOwner } from "@/lib/account/owner-store";
import { convex } from "@/lib/convex-client";
import { toConfirmedFields, type LabelFormState } from "@/lib/label/fields";
import { isNetworkError } from "@/lib/network-error";
import { isOffline } from "@/lib/network-state";
import { reportError } from "@/lib/observability";

import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { ConfirmedSource } from "../../../convex/lib/validators";
import type { NamingFields } from "./use-corpus-matches";

export const CONFIRM_WAIT_MS = 10_000;
const UNAVAILABLE = "Couldn’t reach Artlog. You can save these details privately or try confirming again.";
const FAILED = {
  confirm: "Couldn’t confirm these details. Try again.",
  link: "Couldn’t choose this artwork. Try again.",
};

type Pending = { kind: "confirm" } | { kind: "link"; objectId: Id<"objects"> };
// Unreachable offers the private save; any other failure is the action's own retry prompt.
type Failure = "unavailable" | Pending["kind"];

/** Confirms a scan's details or links the catalogue work they name, then returns to its result page, which now names the work. */
export function useConfirmDetails(scanId: Id<"scans"> | undefined, source: ConfirmedSource) {
  const router = useRouter();
  const offline = isOffline(useNetworkState());
  const offlineNow = useRef(offline);
  const [busy, setBusy] = useState<Pending>();
  const [failure, setFailure] = useState<Failure>();
  const pending = useRef<(() => void) | undefined>(undefined);

  useEffect(() => {
    offlineNow.current = offline;
    if (offline) pending.current?.();
  }, [offline]);
  useEffect(
    () => () => {
      const cancel = pending.current;
      pending.current = undefined;
      cancel?.();
    },
    [],
  );

  async function submit(scan: Id<"scans">, action: Pending, write: () => Promise<unknown>) {
    // Match previews retain the callback from when they opened, but connectivity can change before choosing.
    if (pending.current || offlineNow.current) return;
    const owner = captureOwner();
    let cancel!: () => void;
    const disconnected = new Promise<never>((_, reject) => {
      cancel = () => reject(new Error("Network request timed out"));
    });
    pending.current = cancel;
    const current = () => pending.current === cancel && owner.isCurrent();
    const timeout = setTimeout(cancel, CONFIRM_WAIT_MS);
    setBusy(action);
    setFailure(undefined);
    try {
      // Convex retains an offline mutation for reconnection. Stop waiting without letting its late reply navigate.
      await Promise.race([write(), disconnected]);
      // Busy until the screen is gone: the router acts after the next render, and idle edits would ask to be discarded.
      if (current()) router.dismissTo({ pathname: "/result/[scanId]", params: { scanId: scan } });
      else setBusy(undefined);
    } catch (cause) {
      setBusy(undefined);
      if (!current()) return;
      const networkFailure = isNetworkError(cause);
      if (!networkFailure) {
        reportError(cause, action.kind === "link" ? "result.link_artwork" : "result.confirm_details");
      }
      setFailure(networkFailure ? "unavailable" : action.kind);
    } finally {
      clearTimeout(timeout);
      if (pending.current === cancel) pending.current = undefined;
    }
  }

  async function confirm(form: LabelFormState) {
    const fields = toConfirmedFields(form);
    if (!scanId || !fields) return;
    await submit(scanId, { kind: "confirm" }, () => convex.mutation(api.scans.confirm, { scanId, source, fields }));
  }

  /** `fields` are the details the match was found from, not whatever the form holds now. */
  async function link(objectId: Id<"objects">, fields: NamingFields) {
    if (!scanId) return;
    await submit(scanId, { kind: "link", objectId }, () =>
      convex.mutation(api.scans.link, { scanId, objectId, source, fields }),
    );
  }

  return {
    confirming: busy?.kind === "confirm",
    linking: busy?.kind === "link" ? busy.objectId : undefined,
    busy: !!busy,
    error: failure && (failure === "unavailable" ? UNAVAILABLE : FAILED[failure]),
    confirm,
    link,
    offline,
    unavailable: failure === "unavailable",
  };
}
