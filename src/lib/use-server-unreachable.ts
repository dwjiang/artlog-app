import { useConvex } from "convex/react";
import { useNetworkState } from "expo-network";
import { useCallback, useSyncExternalStore } from "react";

import { isOffline } from "./network-state";

/**
 * Whether a question to the server would go unanswered for now: the phone is offline, or Convex has failed to connect
 * and has not caught up since. The second covers a Wi-Fi without internet and the wait for the next attempt.
 */
export function useServerUnreachable(): boolean {
  const client = useConvex();
  const offline = isOffline(useNetworkState());
  const subscribe = useCallback((listener: () => void) => client.subscribeToConnectionState(listener), [client]);
  const retrying = useSyncExternalStore(subscribe, () => client.connectionState().connectionRetries > 0);
  return offline || retrying;
}
