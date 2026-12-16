import { useSyncExternalStore } from "react";

let installationOwner: string | undefined;
let activeOwner: string | undefined;
let serverScope: string | undefined;
let generation = 0;
let ownerGeneration = 0;
const listeners = new Set<() => void>();
const ownerListeners = new Set<() => void>();
const switchListeners = new Set<() => void>();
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
  for (const listener of ownerListeners) listener();
  if (switched) for (const listener of switchListeners) listener();
  for (const listener of listeners) listener();
}
export function anonymousOwner(): string {
  if (!installationOwner) throw new Error("Journal owner is not initialized");
  return installationOwner;
}
export function getLocalOwner(): string {
  if (!activeOwner) throw new Error("Journal owner is not initialized");
  return activeOwner;
}
export function getServerScope(): string {
  if (!serverScope) throw new Error("Journal sync is not ready");
  return serverScope;
}
export function switchOwner(owner: string, scope?: string): void {
  if (owner === activeOwner && scope === serverScope) return;
  const changedOwner = activeOwner !== owner;
  activeOwner = owner;
  serverScope = scope;
  generation++;
  if (changedOwner) {
    ownerGeneration++;
    for (const listener of ownerListeners) listener();
    for (const listener of switchListeners) listener();
  }
  for (const listener of listeners) listener();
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
export function subscribeOwner(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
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

export function subscribeOwnerChange(listener: () => void): () => void {
  ownerListeners.add(listener);
  return () => {
    ownerListeners.delete(listener);
  };
}

/** Fires when the journal owner changes; an auth pause invalidates account work but keeps the owner's local state. */
export function subscribeOwnerSwitch(listener: () => void): () => void {
  switchListeners.add(listener);
  return () => {
    switchListeners.delete(listener);
  };
}
