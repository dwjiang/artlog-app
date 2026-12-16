import * as Notifications from "expo-notifications";
import { useSyncExternalStore } from "react";
import { AppState, type NativeEventSubscription } from "react-native";

import { reportError } from "@/lib/observability";

export type NotificationPermission = "granted" | "denied" | "undetermined";

const listeners = new Set<() => void>();
let known: NotificationPermission | undefined;
let foreground: NativeEventSubscription | undefined;

export function permissionState({ ios, granted, canAskAgain }: Notifications.NotificationPermissionsStatus) {
  switch (ios?.status) {
    case Notifications.IosAuthorizationStatus.AUTHORIZED:
    case Notifications.IosAuthorizationStatus.PROVISIONAL:
    case Notifications.IosAuthorizationStatus.EPHEMERAL:
      return "granted";
    case Notifications.IosAuthorizationStatus.NOT_DETERMINED:
      return "undetermined";
    case Notifications.IosAuthorizationStatus.DENIED:
      return "denied";
    default:
      return granted ? "granted" : canAskAgain ? "undetermined" : "denied";
  }
}

function publish(status: Notifications.NotificationPermissionsStatus): NotificationPermission {
  known = permissionState(status);
  for (const listener of listeners) listener();
  return known;
}

export async function notificationPermission(): Promise<NotificationPermission> {
  return publish(await Notifications.getPermissionsAsync());
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  return publish(
    await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowBadge: true, allowSound: true } }),
  );
}

const refresh = () =>
  void notificationPermission().catch((cause: unknown) =>
    reportError(cause, "notifications.permission", { level: "warning" }),
  );

function subscribe(listener: () => void) {
  listeners.add(listener);
  refresh();
  // One read per return to the app serves every mounted hook.
  foreground ??= AppState.addEventListener("change", (state) => {
    if (state === "active") refresh();
  });
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    foreground?.remove();
    foreground = undefined;
  };
}

/** The current permission, rechecked whenever the app returns to the foreground (people change it in Settings). */
export function useNotificationPermission(): NotificationPermission | undefined {
  return useSyncExternalStore(subscribe, () => known);
}
