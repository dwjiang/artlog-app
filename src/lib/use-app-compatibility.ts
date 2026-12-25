import Constants from "expo-constants";
import { addNetworkStateListener } from "expo-network";
import { useEffect, useState } from "react";
import { AppState } from "react-native";

import { isIosBuildSupported, parseIosBuild } from "@/shared/app-compatibility";

import { api } from "../../convex/_generated/api";
import { type AppPolicy, cachePolicy, checkArgs, fetchPolicy, readCachedPolicy } from "./app-compatibility";
import { convex } from "./convex-client";
import { restoreFeaturesOff, setFeaturesOff } from "./feature-switch";
import { isNetworkError } from "./network-error";
import { hasInternetSignal } from "./network-state";
import { reportError } from "./observability";

const checkTimeoutMs = 4_000;
const checkIntervalMs = 60_000;

export function useAppCompatibility() {
  // Undefined while checking, null if offline without a policy for this installation.
  const [policy, setPolicy] = useState<AppPolicy | null>();
  const build = Constants.platform?.ios?.buildNumber ?? null;

  useEffect(() => {
    let disposed = false;
    let fallback: AppPolicy | null | undefined;
    let request: AbortController | null = null;
    let timeout: ReturnType<typeof setTimeout> | undefined;

    function accept(next: AppPolicy) {
      setFeaturesOff(next.off);
      setPolicy(next);
      void cachePolicy(next);
    }

    async function refresh() {
      if (disposed || fallback === undefined || request || AppState.currentState !== "active") return;
      const controller = new AbortController();
      request = controller;
      timeout = setTimeout(() => controller.abort(), checkTimeoutMs);
      try {
        const next = await fetchPolicy(controller.signal);
        if (disposed || request !== controller || controller.signal.aborted) return;
        accept(next);
      } catch (cause) {
        if (!controller.signal.aborted && !isNetworkError(cause)) reportError(cause, "app-update.check");
      } finally {
        if (request === controller) {
          clearTimeout(timeout);
          request = null;
          if (!disposed) setPolicy((current) => (current === undefined ? fallback : current));
        }
      }
    }

    function cancel() {
      request?.abort();
      request = null;
      clearTimeout(timeout);
    }

    void readCachedPolicy().then((cached) => {
      if (disposed) return;
      // A cached pass must not mount navigation or start sync before the live check finishes.
      fallback = cached ?? null;
      restoreFeaturesOff(cached?.off);
      void refresh();
    });
    const watch = convex.watchQuery(api.appCompatibility.check, checkArgs);
    const applyWatched = () => {
      let next: AppPolicy | undefined;
      try {
        next = watch.localQueryResult();
      } catch (cause) {
        reportError(cause, "app-update.watch");
        return;
      }
      if (disposed || next === undefined) return;
      // A pushed answer is newer than the saved one and any check still in flight.
      cancel();
      accept(next);
    };
    const unwatch = watch.onUpdate(applyWatched);
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
      else if (state === "background") cancel();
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
  }, []);

  useEffect(() => {
    if (build === null || !parseIosBuild(build)) {
      reportError(new Error("Native iOS build number unavailable"), "app-update.build");
    }
  }, [build]);

  return {
    loading: policy === undefined,
    updateRequired: !!policy && (!policy.modelSupported || !isIosBuildSupported(build, policy.minimum)),
  };
}
