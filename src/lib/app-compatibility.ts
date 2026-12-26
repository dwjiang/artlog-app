import { ConvexHttpClient } from "convex/browser";
import type { FunctionReturnType } from "convex/server";
import { Paths } from "expo-file-system";
import { getInfoAsync, readAsStringAsync, writeAsStringAsync } from "expo-file-system/legacy";

import { parseIosBuild } from "@/shared/app-compatibility";
import model from "@/shared/model/model-version.json";

import { api } from "../../convex/_generated/api";
import { getInstallationId, installationStorage } from "./installation-storage";
import { reportError } from "./observability";

const storageKey = "appCompatibility";
const cacheUri = () => `${Paths.document.uri.replace(/\/$/, "")}/app-compatibility.json`;
const deployment = process.env.EXPO_PUBLIC_CONVEX_URL!;

// Older servers and saved answers have no list, and a bad one must not block the app, so feature-switch.ts checks it.
export type AppPolicy = Omit<FunctionReturnType<typeof api.appCompatibility.check>, "off"> & { off?: unknown };
export const checkArgs = { modelVersion: model.modelVersion };

function validMinimum(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && parseIosBuild(value) !== null);
}

export async function readCachedPolicy(): Promise<AppPolicy | undefined> {
  try {
    const uri = cacheUri();
    const { exists } = await getInfoAsync(uri);
    // Read the legacy cache until the first successful file write.
    const stored = exists ? await readAsStringAsync(uri) : await installationStorage.getItem(storageKey);
    if (stored === null) return undefined;
    const cached: unknown = JSON.parse(stored);
    if (
      typeof cached !== "object"
      || cached === null
      || !("deployment" in cached)
      || cached.deployment !== deployment
      || (exists && (!("installation" in cached) || cached.installation !== getInstallationId()))
    ) {
      return undefined;
    }
    if (!("minimum" in cached) || !validMinimum(cached.minimum)) throw new Error("Invalid cached app compatibility");
    // A build minimum survives upgrades. A recognition block belongs only to the model we checked.
    const sameModel = "modelVersion" in cached && cached.modelVersion === model.modelVersion;
    return {
      minimum: cached.minimum,
      modelSupported: !sameModel || !("modelSupported" in cached) || cached.modelSupported !== false,
      off: "off" in cached ? cached.off : undefined,
    };
  } catch (cause) {
    reportError(cause, "app-update.read-cache");
    return undefined;
  }
}

export async function cachePolicy(policy: AppPolicy): Promise<void> {
  try {
    // The policy is public, and the iOS file API atomically replaces the previous offline answer.
    await writeAsStringAsync(
      cacheUri(),
      JSON.stringify({ installation: getInstallationId(), deployment, ...checkArgs, ...policy }),
    );
  } catch (cause) {
    reportError(cause, "app-update.write-cache");
  }
}

export async function fetchPolicy(signal: AbortSignal): Promise<AppPolicy> {
  const client = new ConvexHttpClient(deployment, {
    logger: false,
    fetch: (input, init) => fetch(input, { ...init, signal }),
  });
  const policy = await client.query(api.appCompatibility.check, checkArgs);
  if (!validMinimum(policy?.minimum) || typeof policy.modelSupported !== "boolean") {
    throw new Error("Invalid app compatibility response");
  }
  return policy;
}
