import { useNetworkState } from "expo-network";

import { isOffline } from "@/lib/network-state";
import { useDeviceStatus } from "@/lib/use-device-ready";

/**
 * Catalog queries need a registered device; `scope` resets their results when that changes. They stay subscribed
 * through a dropped connection, so loaded pages and their cursors survive a reconnect.
 */
export function useCatalogReady() {
  const device = useDeviceStatus();
  const offline = isOffline(useNetworkState());
  const ready = device.status === "ready";
  return { ready, offline, error: device.error, retry: device.retry, scope: `catalog:${ready}` };
}
