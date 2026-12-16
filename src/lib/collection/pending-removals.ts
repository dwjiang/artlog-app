import { useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { softDeleteSavedWork } from "@/db/repos/saved-works";
import { addBreadcrumb, reportError } from "@/lib/observability";

type Removal = {
  owner: string;
  localId: string;
  title: string;
  status: "undoable" | "saving" | "failed";
};
type RemovedWork = Pick<Removal, "owner" | "localId">;
type Phase = Removal["status"] | "absent" | "committed";
// `transition` is the only writer. It makes the moves this table lists and refuses the rest: a stale toast's Retry or
// Undo, a timer that outlived its removal, or removing again while a removal is still undoable or saving.
const sources: Record<Exclude<Phase, "absent"> | "undone", readonly Phase[]> = {
  undoable: ["absent", "failed"],
  saving: ["undoable", "failed"],
  failed: ["saving"],
  committed: ["saving"],
  undone: ["undoable", "failed"],
};
let pending: Removal[] = [];
// Session tombstones prevent independent live queries from restoring a save before their SQLite notifications arrive.
const committed = new Map<string, RemovedWork>();
let hidden: RemovedWork[] = [];
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();
const key = (item: RemovedWork) => `${item.owner}:${item.localId}`;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function emit() {
  hidden = [...committed.values(), ...pending.filter((item) => item.status !== "failed")];
  for (const listener of listeners) listener();
}
function phase(item: RemovedWork): Phase {
  if (committed.has(key(item))) return "committed";
  return pending.find((row) => key(row) === key(item))?.status ?? "absent";
}
// Returns the phase the removal left, or undefined when the move is refused.
function transition(item: Omit<Removal, "status">, to: keyof typeof sources): Phase | undefined {
  const from = phase(item);
  if (!sources[to].includes(from)) return undefined;
  clearTimeout(timers.get(key(item)));
  timers.delete(key(item));
  const { owner, localId, title } = item;
  const rest = pending.filter((row) => key(row) !== key(item));
  if (to === "committed") committed.set(key(item), { owner, localId });
  pending =
    to === "committed" || to === "undone"
      ? rest
      : from === "absent"
        ? [...pending, { owner, localId, title, status: to }]
        : pending.map((row) => (key(row) === key(item) ? { ...row, status: to } : row));
  emit();
  return from;
}
export function undoRemoval(item: RemovedWork) {
  const removal = pending.find((row) => key(row) === key(item));
  if (removal && transition(removal, "undone")) addBreadcrumb("collection.remove.undone");
}
type CommitTrigger = "timer" | "leaving-foreground" | "manual";

export function commitRemoval(item: Removal) {
  return commit(item, "manual");
}

async function commit(item: Omit<Removal, "status">, trigger: CommitTrigger) {
  const state = AppState.currentState;
  const appState = state === "active" || state === "inactive" || state === "background" ? state : "unknown";
  const from = transition(item, "saving");
  if (!from) return;
  addBreadcrumb("collection.remove.commit", {
    retry: from === "failed",
  });
  try {
    await softDeleteSavedWork(item.localId, Date.now(), item.owner);
    addBreadcrumb("collection.remove.committed");
    transition(item, "committed");
  } catch (cause) {
    reportError(cause, "collection.remove", { data: { trigger, appState } });
    transition(item, "failed");
  }
}
// The toast already reports the removal, so leaving the foreground commits it instead of losing the timer with the process.
let appState: { remove: () => void } | undefined;
function commitUndoable() {
  for (const row of pending) {
    if (row.status === "undoable") void commit(row, "leaving-foreground");
  }
}
export function scheduleRemoval(item: Omit<Removal, "status">) {
  if (!transition(item, "undoable")) return;
  addBreadcrumb("collection.remove.scheduled");
  timers.set(
    key(item),
    setTimeout(() => {
      void commit(item, "timer");
    }, 6000),
  );
  appState ??= AppState.addEventListener("change", (state) => {
    if (state !== "active") commitUndoable();
  });
}
/** True while the removal is undoable or saving; a failed or committed removal is not pending. */
export function isRemovalPending(item: RemovedWork) {
  const current = phase(item);
  return current === "undoable" || current === "saving";
}
export function usePendingRemovals() {
  return useSyncExternalStore(subscribe, () => pending);
}
export function useRemovedWorkIds(owner: string) {
  return useSyncExternalStore(subscribe, () => hidden)
    .filter((item) => item.owner === owner)
    .map((item) => item.localId);
}
