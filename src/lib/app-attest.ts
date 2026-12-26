import * as AppIntegrity from "@expo/app-integrity";
import { AppState } from "react-native";

import { appStateLabel } from "./app-state";
import { addBreadcrumb } from "./observability";

export const APP_ATTEST_KEY_ID = "appAttestKeyId";

export type AppAttest = {
  generateKey(): Promise<string>;
  /** Returns the base64 attestation object for `challenge`, hashed with SHA-256 on the device. */
  attestKey(keyId: string, challenge: string): Promise<string>;
  /** Returns the base64 assertion over `challenge`, hashed with SHA-256 on the device. */
  generateAssertion(keyId: string, challenge: string): Promise<string>;
};

async function observeNativeCall<T>(
  operation: "generate_key" | "attest_key" | "generate_assertion",
  call: () => Promise<T>,
): Promise<T> {
  const started = Date.now();
  const stateBefore = appStateLabel();
  let stateChanges = 0;
  let memoryWarning = false;
  const lifecycle = AppState.addEventListener("change", () => {
    stateChanges = Math.min(stateChanges + 1, 100);
  });
  const memory = AppState.addEventListener("memoryWarning", () => {
    memoryWarning = true;
  });
  function record(phase: "start" | "success" | "failure"): void {
    addBreadcrumb(`auth.app_attest.${phase}`, {
      operation,
      elapsed_ms: phase === "start" ? 0 : Math.min(Math.max(Date.now() - started, 0), 300_000),
      state_before: stateBefore,
      state_after: appStateLabel(),
      state_changes: stateChanges,
      memory_warning: memoryWarning,
    });
  }
  record("start");
  try {
    const value = await call();
    record("success");
    return value;
  } catch (error) {
    record("failure");
    throw error;
  } finally {
    lifecycle.remove();
    memory.remove();
  }
}

export function getAppAttest(): AppAttest | null {
  if (!AppIntegrity.isSupported) return null;
  return {
    generateKey: () => observeNativeCall("generate_key", () => AppIntegrity.generateKeyAsync()),
    attestKey: (keyId, challenge) =>
      observeNativeCall("attest_key", () => AppIntegrity.attestKeyAsync(keyId, challenge)),
    generateAssertion: (keyId, challenge) =>
      observeNativeCall("generate_assertion", () => AppIntegrity.generateAssertionAsync(keyId, challenge)),
  };
}
