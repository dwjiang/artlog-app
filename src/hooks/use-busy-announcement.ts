import { useEffect } from "react";
import { AccessibilityInfo } from "react-native";

export function useBusyAnnouncement(busy: boolean, label: string) {
  useEffect(() => {
    if (busy) AccessibilityInfo.announceForAccessibility(`${label}. In progress.`);
  }, [busy, label]);
}
