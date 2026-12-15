import Constants from "expo-constants";
import { addNetworkStateListener } from "expo-network";
import { useEffect, useState } from "react";
import { AppState } from "react-native";

import { isIosBuildSupported, parseIosBuild } from "@/shared/app-compatibility";

import { cacheMinimum, fetchMinimum, readCachedMinimum } from "./app-compatibility";
import { hasInternetSignal } from "./network-state";
import { reportError } from "./observability";

const checkTimeoutMs = 4_000;
const checkIntervalMs = 60_000;

// `unknown` is the documented fail-open: no saved answer and the first check failed or timed out.
type Requirement = { status: "pending" } | { status: "known"; minimum: string | null } | { status: "unknown" };

export function useAppCompatibility() {
  const [requirement, setRequirement] = useState<Requirement>({ status: "pending" });
  const build = Constants.platform?.ios?.buildNumber ?? null;

  useEffect(() => {
    let disposed = false;
    let initialized = false;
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
        setRequirement({ status: "known", minimum: next });
        await cacheMinimum(next);
      } catch (cause) {
        if (!controller.signal.aborted) reportError(cause, "app-update.check");
      } finally {
        if (request === controller) {
          clearTimeout(timeout);
          request = null;
          if (!disposed) setRequirement((current) => (current.status === "pending" ? { status: "unknown" } : current));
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
      if (cached !== undefined) setRequirement({ status: "known", minimum: cached });
      initialized = true;
      void refresh();
    });
    // A brief interruption such as Control Center leaves the app inactive, not backgrounded, and keeps the check.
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
    loading: requirement.status === "pending",
    updateRequired: requirement.status === "known" && !isIosBuildSupported(build, requirement.minimum),
  };
}
