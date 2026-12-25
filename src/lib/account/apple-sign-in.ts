import * as AppleAuthentication from "expo-apple-authentication";
import { AppState } from "react-native";

import { addBreadcrumb } from "@/lib/observability";

import { diagnosticAppState, signInPresentationSnapshot } from "../../../modules/sign-in-diagnostics/src";
import { presentWhenActive } from "./sign-in-presentation";

const failureCodes = new Set([
  "ERR_WINDOW_UNAVAILABLE",
  "ERR_REQUEST_FAILED",
  "ERR_REQUEST_NOT_HANDLED",
  "ERR_REQUEST_NOT_INTERACTIVE",
  "ERR_REQUEST_UNKNOWN",
  "ERR_INVALID_OPERATION",
  "ERR_INVALID_SCOPE",
]);

function errorCode(error: unknown): unknown {
  // Do not inspect raw messages or native userInfo, which may contain account data.
  return error && typeof error === "object" && "code" in error ? error.code : undefined;
}

export async function appleSignIn(
  purpose: "sign_in" | "revocation",
  options?: AppleAuthentication.AppleAuthenticationSignInOptions,
): Promise<AppleAuthentication.AppleAuthenticationCredential> {
  const started = Date.now();
  const data: Record<string, string | number | boolean> = { diagnostic_version: 2, purpose };
  const snapshot = async (phase: "before" | "after") => {
    for (const [key, value] of Object.entries(await signInPresentationSnapshot())) data[`${phase}_${key}`] = value;
    data[`${phase}_state`] = diagnosticAppState(AppState.currentState);
  };
  const record = (phase: "start" | "success" | "failure") => {
    const elapsed_ms = Math.min(600_000, Math.max(0, Date.now() - started));
    addBreadcrumb(`auth.apple_native.${phase}`, { ...data, elapsed_ms });
  };
  return presentWhenActive(
    async () => {
      await snapshot("before");
      record("start");
      try {
        const credential = await AppleAuthentication.signInAsync(options);
        record("success");
        return credential;
      } catch (error) {
        const code = errorCode(error);
        if (code !== "ERR_REQUEST_CANCELED") {
          data.error_code = typeof code === "string" && failureCodes.has(code) ? code : "unknown";
          await snapshot("after");
          record("failure");
        }
        throw error;
      }
    },
    (error) => errorCode(error) === "ERR_WINDOW_UNAVAILABLE",
    data,
  );
}
