import { useEffect } from "react";
import { AccessibilityInfo } from "react-native";

/**
 * Has VoiceOver speak `message` once it finishes what it is already saying. iOS has no live regions and an alert role
 * is silent, so text that changes on its own is otherwise heard only by someone who moves onto it.
 */
export function announce(message: string) {
  AccessibilityInfo.announceForAccessibilityWithOptions(message, { priority: "low" });
}

/** Announces `message` each time it appears or changes. */
export function useAnnouncement(message: string | undefined) {
  useEffect(() => {
    if (message) announce(message);
  }, [message]);
}
