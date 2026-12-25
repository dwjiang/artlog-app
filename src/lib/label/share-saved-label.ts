import { addNetworkStateListener, getNetworkStateAsync } from "expo-network";
import { AppState } from "react-native";

import { findCapturePhoto } from "@/db/repos/artwork-album";
import { getPendingScan } from "@/db/repos/pending-scans";
import { getSavedWork } from "@/db/repos/saved-works";
import { listSettings, removeSetting, setSetting } from "@/db/repos/settings";
import { captureOwner } from "@/lib/account/owner-store";
import { errorMessage, isTransientError } from "@/lib/network-error";
import { hasInternetSignal, isOffline } from "@/lib/network-state";
import { reportError } from "@/lib/observability";

import {
  contributeLabel,
  contributionErrorMessage,
  type ContributionOutcome,
  type ContributeInput,
} from "./contribute";

export type ContributionAttempt = { result: ContributionOutcome; error?: never } | { error: string; result?: never };

// The capture bytes stay in pendingScans; a queued share keeps only what the flusher needs to rebuild the input.
type PendingShare = {
  scanId: ContributeInput["scanId"];
  captureLocalId: string;
  savedLocalId: string;
  state: ContributeInput["state"];
};
const key = (owner: string, scanId: string) => `pendingShare:${owner}:${scanId}`;
const inFlight = new Map<string, Promise<ContributionAttempt>>();
// The crop's storage or the shared index was only briefly unavailable, so the same share can go through later.
const SERVER_BUSY = /^(?:Crop upload failed with HTTP (?:429|5\d\d)|contribution_busy)$/;

/** Shares a saved work; a transport failure or a busy server leaves the share queued for the next flush, other failures wait for the person. */
export function shareSavedLabel(input: ContributeInput, savedLocalId: string): Promise<ContributionAttempt> {
  const id = key(input.capture.owner, input.scanId);
  const running = inFlight.get(id);
  if (running) return running;
  const attempt = (async (): Promise<ContributionAttempt> => {
    const queued: PendingShare = {
      scanId: input.scanId,
      captureLocalId: input.capture.localId,
      savedLocalId,
      state: input.state,
    };
    await setSetting(id, JSON.stringify(queued));
    try {
      const result = await contributeLabel(input);
      await removeSetting(id);
      return { result };
    } catch (error) {
      reportError(error, "label.share");
      if (!isTransientError(error) && !SERVER_BUSY.test(errorMessage(error))) await removeSetting(id);
      return { error: contributionErrorMessage(error) };
    }
  })().finally(() => inFlight.delete(id));
  inFlight.set(id, attempt);
  return attempt;
}

let flushing: Promise<void> | undefined;
/** Retries queued shares one run at a time; a share whose capture left the phone or whose artwork was deleted is dropped. */
export function flushPendingShares(): Promise<void> {
  if (flushing) return flushing;
  flushing = (async () => {
    // Callers that join a run begun for an earlier owner or scope are waiting on the current one, so it starts over.
    let current;
    do {
      current = captureOwner();
      await flushOwnerShares(current);
    } while (!current.isCurrent());
  })()
    .catch((error: unknown) => {
      reportError(error, "label.flush_shares");
      console.warn("Could not flush queued shares", error);
    })
    .finally(() => {
      flushing = undefined;
    });
  return flushing;
}

async function flushOwnerShares(current: ReturnType<typeof captureOwner>): Promise<void> {
  if (!current.scope || isOffline(await getNetworkStateAsync())) {
    return;
  }
  for (const { key: id, value } of await listSettings(key(current.owner, ""))) {
    if (!current.isCurrent()) return;
    const share = readShare(value);
    if (!share) {
      reportError(new Error("Queued share could not be read"), "label.flush_shares");
      await removeSetting(id);
      continue;
    }
    const capture = await getPendingScan(share.captureLocalId, current.owner);
    if (!capture || !(await isSaved(share, capture.localId, current.owner))) {
      await removeSetting(id);
      continue;
    }
    await shareSavedLabel({ scanId: share.scanId, capture, state: share.state }, share.savedLocalId);
  }
}

// Dropping an unreadable row keeps it from stopping every later flush before the shares queued after it.
function readShare(value: string): PendingShare | undefined {
  try {
    const share = JSON.parse(value) as Partial<PendingShare> | null;
    return typeof share?.captureLocalId === "string" ? (share as PendingShare) : undefined;
  } catch {
    return undefined;
  }
}

// The capture's album row follows the photo into whichever artwork it is merged; a delete and re-save tombstones that
// row and creates another, so the share also stands while the artwork it was queued for is still in the collection.
async function isSaved(share: PendingShare, captureLocalId: string, owner: string): Promise<boolean> {
  const photo = findCapturePhoto(captureLocalId, owner);
  for (const localId of new Set([photo?.savedLocalId, share.savedLocalId])) {
    if (localId && (await getSavedWork(localId, owner))?.deletedAt === null) {
      return true;
    }
  }
  return false;
}

/** Flushes now, on reconnect and on foreground. */
export function startPendingShareFlusher(): () => void {
  void flushPendingShares();
  const network = addNetworkStateListener((state) => {
    if (hasInternetSignal(state)) {
      void flushPendingShares();
    }
  });
  const appState = AppState.addEventListener("change", (state) => {
    if (state === "active") void flushPendingShares();
  });
  return () => {
    network.remove();
    appState.remove();
  };
}
