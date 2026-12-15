import { useConvexAuth, useQueries, type RequestForQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useMemo, useSyncExternalStore } from "react";

import { reportError } from "@/lib/observability";

import { api } from "../../convex/_generated/api";

export type DeviceStatus = "pending" | "ready" | "failed";

// The client keeps a failed result for as long as any screen subscribes, so a retry drops every subscription for one
// commit and the next subscription asks the server again.
let dropped = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const readDropped = () => dropped;
function setDropped(value: boolean) {
  if (dropped === value) return;
  dropped = value;
  for (const listener of listeners) listener();
}

/**
 * Whether `requireDevice` queries can run: pending until the anonymous session and device row exist, failed while the
 * device check errors (a banned device, for one) until the server answers otherwise or `retry` asks again.
 */
export function useDeviceStatus(): { status: DeviceStatus; error?: Error; retry: () => void } {
  const { isAuthenticated } = useConvexAuth();
  const resubscribing = useSyncExternalStore(subscribe, readDropped);
  const deviceQuery = useMemo(
    (): RequestForQueries => (isAuthenticated && !resubscribing ? { device: { query: api.devices.me, args: {} } } : {}),
    [isAuthenticated, resubscribing],
  );
  const { device }: { device?: FunctionReturnType<typeof api.devices.me> | Error } = useQueries(deviceQuery);
  useEffect(() => {
    if (device instanceof Error) reportError(device, "auth.device_status");
  }, [device]);
  useEffect(() => {
    if (resubscribing) setDropped(false);
  }, [resubscribing]);
  const error = device instanceof Error ? device : undefined;
  const status: DeviceStatus = error ? "failed" : device ? "ready" : "pending";
  return {
    status,
    error,
    retry: () => {
      if (error) setDropped(true);
    },
  };
}

/** True once the anonymous session is signed in and the device row exists, so `requireDevice` queries can run. */
export function useDeviceReady(): boolean {
  return useDeviceStatus().status === "ready";
}
