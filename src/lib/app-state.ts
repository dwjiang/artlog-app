import { AppState } from "react-native";

/** The app's state for diagnostics; anything but the three states iOS reports reads as "unknown". */
export function appStateLabel(): "active" | "inactive" | "background" | "unknown" {
  const state = AppState.currentState;
  return state === "active" || state === "inactive" || state === "background" ? state : "unknown";
}
