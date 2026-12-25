import { ConvexError } from "convex/values";
import * as Device from "expo-device";

import { APP_ATTEST_KEY_ID, getAppAttest, type AppAttest } from "@/lib/app-attest";
import { convex } from "@/lib/convex-client";
import { getDeviceAuthSecret } from "@/lib/device-credentials";
import { installationStorage } from "@/lib/installation-storage";
import { stableStringify } from "@/shared/attestation/stable-stringify";

import { api } from "../../convex/_generated/api";

export type SignedPayload = {
  nonce: string;
  assertionBase64: string;
  payloadJson: string;
};

/** False on Macs, which never support App Attest, including iPhone apps on Apple silicon. */
export function canAttest(): boolean {
  return getAppAttest() !== null || !Device.isDevice;
}

// Restoring an iPhone from its backup brings back the saved key id and device secret, but not the key itself.
function isLostKey(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ERR_APP_INTEGRITY_INVALID_KEY";
}

let replacement: Promise<string> | null = null;

function replaceLostKey(appAttest: AppAttest, lostKeyId: string): Promise<string> {
  replacement ??= attestNewKey(appAttest, lostKeyId).finally(() => {
    replacement = null;
  });
  return replacement;
}

async function attestNewKey(appAttest: AppAttest, lostKeyId: string): Promise<string> {
  const savedKeyId = await installationStorage.getItem(APP_ATTEST_KEY_ID);
  // Another write replaced the key while this one was signing.
  if (savedKeyId !== null && savedKeyId !== lostKeyId) return savedKeyId;
  const { nonce } = await convex.mutation(api.devices.createChallenge, { purpose: "attest" });
  const keyId = await appAttest.generateKey();
  const attestationBase64 = await appAttest.attestKey(keyId, nonce);
  await convex.action(api.devices.attestDevice, {
    keyId,
    attestationBase64,
    nonce,
    deviceSecret: await getDeviceAuthSecret(),
  });
  // Saved only once the server accepts it: an interrupted replacement leaves the lost key id, so the next write retries.
  await installationStorage.setItem(APP_ATTEST_KEY_ID, keyId);
  return keyId;
}

/**
 * Signs an attested write; `null` when this device cannot attest. Simulators get a challenge with an
 * empty assertion, which the server accepts only for simulator devices while attestation is optional.
 * A string is signed as-is so the builders in `shared/attestation/attested-payloads.ts` produce the server's exact bytes.
 */
export async function signPayload(payload: object | string): Promise<SignedPayload | null> {
  if (!canAttest()) return null;
  const appAttest = getAppAttest();

  const payloadJson = typeof payload === "string" ? payload : stableStringify(payload);
  if (!appAttest) {
    const { nonce } = await convex.mutation(api.devices.createChallenge, {
      purpose: "assert",
    });
    return { nonce, assertionBase64: "", payloadJson };
  }
  const keyId = await installationStorage.getItem(APP_ATTEST_KEY_ID);
  if (keyId === null) throw new ConvexError({ code: "device_not_attested" });
  const { nonce } = await convex.mutation(api.devices.createChallenge, {
    purpose: "assert",
  });
  const challenge = `${nonce}.${payloadJson}`;
  const assertionBase64 = await appAttest.generateAssertion(keyId, challenge).catch(async (error: unknown) => {
    if (!isLostKey(error)) throw error;
    return appAttest.generateAssertion(await replaceLostKey(appAttest, keyId), challenge);
  });
  return { nonce, assertionBase64, payloadJson };
}
