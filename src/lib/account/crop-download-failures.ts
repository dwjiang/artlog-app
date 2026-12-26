import { useSyncExternalStore } from "react";

import { createListeners } from "@/lib/listeners";

import { subscribeOwnerSwitch } from "./owner-store";

// Server crops whose download failed for a reason a retry alone will not fix. Session-only: after a relaunch a tile
// shows the download skeleton again until the next sweep fails. Later sweeps keep retrying either way.
const failed = new Set<string>();
const { subscribe, emit } = createListeners();

let ownerSubscription: (() => void) | undefined;

export function recordCropDownloadFailure(storageId: string): void {
  ownerSubscription ??= subscribeOwnerSwitch(() => {
    if (failed.size === 0) return;
    failed.clear();
    emit();
  });
  if (failed.has(storageId)) return;
  failed.add(storageId);
  emit();
}

export function clearCropDownloadFailure(storageId: string): void {
  if (failed.delete(storageId)) emit();
}

export function useCropDownloadFailed(storageId: string | null | undefined): boolean {
  const failedNow = () => !!storageId && failed.has(storageId);
  return useSyncExternalStore(subscribe, failedNow, failedNow);
}
