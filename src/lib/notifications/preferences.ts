import { inArray } from "drizzle-orm";
import { useSyncExternalStore } from "react";
import { AppState, type NativeEventSubscription } from "react-native";

import { db } from "@/db/client";
import { setSetting } from "@/db/repos/settings";
import { settings } from "@/db/schema";
import { reportError } from "@/lib/observability";

export type NotificationPreference =
  | "friends"
  | "reactions"
  | "mentions"
  | "companions"
  | "visitReminders"
  | "exhibitionReminders";
export type NotificationPreferences = Record<NotificationPreference, boolean>;
/** A failed reread keeps the last values it had, if any. */
export type NotificationPreferencesState = { preferences?: NotificationPreferences; failed: boolean };

const keys: Record<NotificationPreference, string> = {
  friends: "notify-friends",
  reactions: "notify-reactions",
  mentions: "notify-mentions",
  companions: "notify-companions",
  visitReminders: "notify-visit-reminders",
  exhibitionReminders: "notify-exhibition-reminders",
};
const loading: NotificationPreferencesState = { failed: false };
const listeners = new Set<() => void>();
let state = loading;
let latest = 0;
let foreground: NativeEventSubscription | undefined;

/** Every kind starts on; the system permission is the first gate. */
export function readPreferences(rows: readonly { key: string; value: string }[]): NotificationPreferences {
  const off = new Set(rows.filter((row) => row.value === "off").map((row) => row.key));
  return {
    friends: !off.has(keys.friends),
    reactions: !off.has(keys.reactions),
    mentions: !off.has(keys.mentions),
    companions: !off.has(keys.companions),
    visitReminders: !off.has(keys.visitReminders),
    exhibitionReminders: !off.has(keys.exhibitionReminders),
  };
}

export async function getNotificationPreferences(): Promise<NotificationPreferences> {
  return readPreferences(
    await db
      .select()
      .from(settings)
      .where(inArray(settings.key, Object.values(keys))),
  );
}

export async function setNotificationPreference(preference: NotificationPreference, on: boolean): Promise<void> {
  await setSetting(keys[preference], on ? "on" : "off");
  if (listeners.size > 0) load();
}

function publish(next: NotificationPreferencesState) {
  state = next;
  for (const listener of listeners) listener();
}

function load() {
  const read = ++latest;
  getNotificationPreferences().then(
    (preferences) => {
      if (read === latest) publish({ preferences, failed: false });
    },
    (cause: unknown) => {
      reportError(cause, "notifications.preferences.load", { level: "warning" });
      if (read === latest) publish({ preferences: state.preferences, failed: true });
    },
  );
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Every mount rereads, and the result reaches every mounted hook, so one good read heals an earlier failure.
  load();
  // Without this retry, a failed read would hold back push registration and both reminder syncs until a switch changes.
  foreground ??= AppState.addEventListener("change", (appState) => {
    if (appState === "active" && state.failed) load();
  });
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    foreground?.remove();
    foreground = undefined;
    // Writes made while nothing listens go unseen, so the next mount starts from loading rather than stale values.
    latest++;
    state = loading;
  };
}

export function useNotificationPreferences(): NotificationPreferencesState {
  return useSyncExternalStore(subscribe, () => state);
}
