import { useSyncExternalStore } from "react";

import { createListeners } from "@/lib/listeners";

let installationOwner: string | undefined;
let activeOwner: string | undefined;
let serverScope: string | undefined;
let generation = 0;
let ownerGeneration = 0;
const listeners = createListeners();
const ownerListeners = createListeners();
const switchListeners = createListeners();
export function initializeOwner(installationId: string, restoredOwner?: string): void {
  const previous = activeOwner;
  installationOwner = `device:${installationId}`;
  activeOwner = restoredOwner ?? installationOwner;
  invalidate(activeOwner !== previous);
}

// Auth transitions invalidate pending account work even before journal sync has supplied a scope.
export function invalidateOwnerIdentity(): void {
  invalidate(false);
}
function invalidate(switched: boolean): void {
  ownerGeneration++;
  serverScope = undefined;
  generation++;
  // Startup has no subscribers yet; erasing the installation does.
  ownerListeners.emit();
  if (switched) switchListeners.emit();
  listeners.emit();
}
export function anonymousOwner(): string {
  if (!installationOwner) throw new Error("Journal owner is not initialized");
  return installationOwner;
}
export function getLocalOwner(): string {
  if (!activeOwner) throw new Error("Journal owner is not initialized");
  return activeOwner;
}
export function switchOwner(owner: string, scope?: string): void {
  if (owner === activeOwner && scope === serverScope) return;
  const changedOwner = activeOwner !== owner;
  activeOwner = owner;
  serverScope = scope;
  generation++;
  if (changedOwner) {
    ownerGeneration++;
    ownerListeners.emit();
    switchListeners.emit();
  }
  listeners.emit();
}
export function captureOwner() {
  const owner = getLocalOwner();
  const version = generation;
  const ownerVersion = ownerGeneration;
  return {
    owner,
    scope: serverScope,
    isCurrent: () => generation === version,
    isOwnerCurrent: () => ownerGeneration === ownerVersion,
  };
}
export const subscribeOwner = listeners.subscribe;
export function useLocalOwner(): string {
  return useSyncExternalStore(subscribeOwner, getLocalOwner, getLocalOwner);
}

export function useInstallationOwner(): string {
  return useSyncExternalStore(subscribeOwner, anonymousOwner, anonymousOwner);
}

export function useOwnerGeneration(): number {
  return useSyncExternalStore(
    subscribeOwner,
    () => generation,
    () => generation,
  );
}

export function useOwnerIdentityGeneration(): number {
  return useSyncExternalStore(
    subscribeOwnerChange,
    () => ownerGeneration,
    () => ownerGeneration,
  );
}

export function useServerScope(): string | undefined {
  return useSyncExternalStore(
    subscribeOwner,
    () => serverScope,
    () => serverScope,
  );
}

export const subscribeOwnerChange = ownerListeners.subscribe;

/** Fires when the journal owner changes; an auth pause invalidates account work but keeps the owner's local state. */
export const subscribeOwnerSwitch = switchListeners.subscribe;
