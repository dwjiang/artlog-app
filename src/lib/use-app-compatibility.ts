import Constants from "expo-constants";
import { addNetworkStateListener } from "expo-network";
import { useEffect, useState } from "react";
import { AppState } from "react-native";

import { isIosBuildSupported, parseIosBuild } from "@/shared/app-compatibility";

import { api } from "../../convex/_generated/api";
import { cacheMinimum, fetchMinimum, readCachedMinimum } from "./app-compatibility";
import { convex } from "./convex-client";
import { hasInternetSignal } from "./network-state";
import { reportError } from "./observability";

const checkTimeoutMs = 4_000;
const checkIntervalMs = 60_000;

/** `waitForCheck` keeps `loading` until the server answers or the check times out, even with a saved answer. */
export function useAppCompatibility({ waitForCheck = false }: { waitForCheck?: boolean } = {}) {
  const [minimum, setMinimum] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const build = Constants.platform?.ios?.buildNumber ?? null;

  useEffect(() => {
    let disposed = false;
    let initialized = false;
    let pushed = false;
    let request: AbortController | null = null;
    let timeout: ReturnType<typeof setTimeout> | undefined;

    async function refresh() {
      if (disposed || !initialized || request || AppState.currentState !== "active") return;
      const controller = new AbortController();
      request = controller;
      timeout = setTimeout(() => controller.abort(), checkTimeoutMs);
      try {
        const next = await fetchMinimum(controller.signal);
        if (disposed || request !== controller || controller.signal.aborted) return;
        setMinimum(next);
        await cacheMinimum(next);
      } catch (cause) {
        if (!controller.signal.aborted) reportError(cause, "app-update.check");
      } finally {
        if (request === controller) {
          clearTimeout(timeout);
          request = null;
          if (!disposed) setLoading(false);
        }
      }
    }

    function cancel() {
      request?.abort();
      request = null;
      clearTimeout(timeout);
    }

    void readCachedMinimum().then((cached) => {
      if (disposed) return;
      // A saved answer opens the app at once; the check below still shows the update screen if the minimum rose.
      if (cached !== undefined && !pushed) {
        setMinimum(cached);
        if (!waitForCheck) setLoading(false);
      }
      initialized = true;
      void refresh();
    });
    // The deploy workflow raises the minimum before deploying, so open apps switch to the update screen first.
    const watch = convex.watchQuery(api.appCompatibility.get, {});
    const applyWatched = () => {
      let next: string | null | undefined;
      try {
        next = watch.localQueryResult();
      } catch (cause) {
        reportError(cause, "app-update.watch");
        return;
      }
      if (disposed || next === undefined) return;
      // A pushed answer is newer than the saved one and any check still in flight.
      pushed = true;
      cancel();
      setMinimum(next);
      setLoading(false);
      void cacheMinimum(next);
    };
    const unwatch = watch.onUpdate(applyWatched);
    applyWatched();
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
      else cancel();
    });
    const network = addNetworkStateListener((state) => {
      if (hasInternetSignal(state)) void refresh();
    });
    const interval = setInterval(() => void refresh(), checkIntervalMs);
    return () => {
      disposed = true;
      cancel();
      unwatch();
      appState.remove();
      network.remove();
      clearInterval(interval);
    };
  }, [waitForCheck]);

  useEffect(() => {
    if (build === null || !parseIosBuild(build)) {
      reportError(new Error("Native iOS build number unavailable"), "app-update.build");
    }
  }, [build]);

  return { loading, updateRequired: !isIosBuildSupported(build, minimum) };
}
