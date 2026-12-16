import { useNotificationPermission, type NotificationPermission } from "./permission";
import { useNotificationPreferences } from "./preferences";

export type ReminderGate = "on" | "off" | "unknown";

/**
 * Whether local reminders of one kind should be pending. Either a refused permission or a switched-off kind is enough
 * to cancel them, while scheduling waits until both are known to allow it.
 */
export function reminderGate(
  permission: NotificationPermission | undefined,
  enabled: boolean | undefined,
): ReminderGate {
  if (permission === "denied" || permission === "undetermined" || enabled === false) return "off";
  return permission === "granted" && enabled === true ? "on" : "unknown";
}

export function useReminderGate(kind: "visitReminders" | "exhibitionReminders"): ReminderGate {
  const permission = useNotificationPermission();
  const { preferences } = useNotificationPreferences();
  return reminderGate(permission, preferences?.[kind]);
}
