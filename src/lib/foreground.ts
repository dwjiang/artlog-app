import { addNetworkStateListener } from "expo-network";
import { AppState } from "react-native";

import { hasInternetSignal } from "./network-state";

/** Calls `run` whenever Artlog becomes active, until the returned function stops it. */
export function onForeground(run: () => void): () => void {
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active") run();
  });
  return () => subscription.remove();
}

/** Like `onForeground`, and also whenever the internet is reachable again. */
export function onForegroundOrReconnect(run: () => void): () => void {
  const stop = onForeground(run);
  const network = addNetworkStateListener((state) => {
    if (hasInternetSignal(state)) run();
  });
  return () => {
    stop();
    network.remove();
  };
}
