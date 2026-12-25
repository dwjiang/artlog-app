import { useAuthActions } from "@convex-dev/auth/react";
import { useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import * as AppleAuthentication from "expo-apple-authentication";
import { router } from "expo-router";
import { useEffect, useState } from "react";

import { setSetting } from "@/db/repos/settings";
import { canAttest, signPayload } from "@/lib/attested-write";
import { convex } from "@/lib/convex-client";
import { resumeDeviceIdentity, signInAnonymously, suspendDeviceIdentity } from "@/lib/device-identity";
import { clearImageCaches } from "@/lib/image-cache";
import { addBreadcrumb, reportError } from "@/lib/observability";
import { playErrorHaptic, playSuccessHaptic } from "@/lib/ui/haptics";
import { useDeviceStatus } from "@/lib/use-device-ready";
import { ACCOUNT_UPDATE_FAILED, socialErrorMessage } from "@/shared/social/errors";

import { api } from "../../../convex/_generated/api";
import { appleSignIn } from "./apple-sign-in";
import { completeJournalClaim, pauseCollectionSync, resumeCollectionSync } from "./collection-sync";
import { eraseLocalData } from "./erase-local-data";
import { googleSignIn, googleSignInAvailable } from "./google-sign-in";
import { anonymousOwner, switchOwner, useLocalOwner } from "./owner-store";
import { offerProfileSetup } from "./profile-setup-offer";

type AccountOperation = "auth.apple_sign_in" | "auth.google_sign_in" | "auth.sign_out" | "auth.delete_account";
type AccountState =
  | { status: "idle" }
  | { status: "running"; operation: AccountOperation }
  | { status: "failed"; message: string };

// One operation at a time across every screen: each pauses the shared collection sync and may replace the session.
let operationInFlight = false;

const isCancellation = (cause: unknown) =>
  !!cause && typeof cause === "object" && "code" in cause && cause.code === "ERR_REQUEST_CANCELED";

// Linking an account is an attested write, so refuse before the provider's sheet rather than after it.
function requireAttestation() {
  if (!canAttest()) throw new ConvexError({ code: "sign_in_unavailable" });
}

// Revoking Sign in with Apple needs a fresh authorization code. Cancelling keeps the account; any other
// failure still deletes it and leaves Artlog in the person's Sign in with Apple apps.
async function appleRevocationCode(): Promise<string | undefined> {
  try {
    return (await appleSignIn("revocation")).authorizationCode ?? undefined;
  } catch (cause) {
    if (isCancellation(cause)) throw cause;
    reportError(cause, "auth.apple_revocation_code", { level: "warning" });
    return undefined;
  }
}

export function useAccount() {
  const device = useDeviceStatus();
  const ready = device.status === "ready";
  const account = useQuery(api.accounts.me, ready ? {} : "skip");
  const owner = useLocalOwner();
  // The server never answers offline; until it does, the journal's owner tells an account from a guest.
  const signedIn = account?.linked ?? owner.startsWith("account:");
  const { signIn, signOut: endSession } = useAuthActions();
  // Offered until the iPhone answers no, so the sign-in sheet never opens on a false "unavailable" line.
  const [available, setAvailable] = useState(true);
  const [state, setState] = useState<AccountState>({ status: "idle" });
  useEffect(() => {
    let active = true;
    void AppleAuthentication.isAvailableAsync()
      .then((value) => {
        if (active) setAvailable(value);
      })
      .catch((cause: unknown) => {
        if (active) setAvailable(false);
        reportError(cause, "auth.apple_availability", { level: "warning" });
      });
    return () => {
      active = false;
    };
  }, []);

  async function perform(name: AccountOperation, operation: () => Promise<void | false>) {
    if (operationInFlight || !ready) return;
    operationInFlight = true;
    setState({ status: "running", operation: name });
    addBreadcrumb(`${name}.start`);
    let settled: AccountState = { status: "idle" };
    try {
      pauseCollectionSync();
      if ((await operation()) !== false) {
        addBreadcrumb(`${name}.success`);
        if (name === "auth.apple_sign_in" || name === "auth.google_sign_in") playSuccessHaptic();
      }
    } catch (cause) {
      if (!isCancellation(cause)) {
        playErrorHaptic();
        reportError(cause, name);
        settled = {
          status: "failed",
          message: socialErrorMessage(cause) ?? ACCOUNT_UPDATE_FAILED,
        };
      }
    } finally {
      operationInFlight = false;
      setState(settled);
      resumeCollectionSync();
    }
  }

  async function linkIdentity(provider: "apple" | "google", providerUserId: string, name?: string) {
    const identity = { provider, providerUserId };
    const signed = await signPayload({ action: "linkAccount", ...identity });
    if (!signed) throw new ConvexError({ code: "sign_in_unavailable" });
    await convex.mutation(api.accounts.linkAccount, {
      ...identity,
      nonce: signed.nonce,
      assertionBase64: signed.assertionBase64,
    });
    offerProfileSetup(name ? { name } : {});
  }

  const signInWithApple = () =>
    perform("auth.apple_sign_in", async () => {
      requireAttestation();
      const { nonce } = await convex.mutation(api.devices.createChallenge, {
        purpose: "apple",
      });
      const credential = await appleSignIn("sign_in", {
        nonce,
        requestedScopes: [
          AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
          AppleAuthentication.AppleAuthenticationScope.EMAIL,
        ],
      });
      if (!credential.identityToken) {
        throw new Error("Apple did not return an identity token");
      }
      await signIn("apple-native", {
        identityToken: credential.identityToken,
        nonce,
      });
      const name = credential.fullName ? AppleAuthentication.formatFullName(credential.fullName).trim() : "";
      await linkIdentity("apple", credential.user, name);
    });

  const signInWithGoogle = () =>
    perform("auth.google_sign_in", async () => {
      requireAttestation();
      const credential = await googleSignIn();
      if (!credential) return false;
      const { nonce } = await convex.mutation(api.devices.createChallenge, { purpose: "google" });
      await signIn("google-native", { identityToken: credential.identityToken, nonce });
      await linkIdentity("google", credential.user, credential.name);
    });

  const signOut = () =>
    perform("auth.sign_out", async () => {
      if (account?.accountId) await completeJournalClaim(account);
      await convex.mutation(api.accounts.unlink, {});
      switchOwner(anonymousOwner());
      await setSetting("activeJournalOwner", anonymousOwner());
      await endSession();
      await clearImageCaches();
      await signInAnonymously(signIn);
    });

  // Guests and accounts alike: the server forgets this identity, then the phone continues as a fresh install.
  const deleteAccount = () =>
    perform("auth.delete_account", async () => {
      const appleAuthorizationCode = account?.provider === "apple" ? await appleRevocationCode() : undefined;
      if (account?.accountId) await completeJournalClaim(account);
      suspendDeviceIdentity();
      try {
        await convex.mutation(api.accounts.deleteAccount, { appleAuthorizationCode });
        // The server has forgotten this identity, so the phone must not keep it even if ending the session fails.
        try {
          await endSession();
        } finally {
          await eraseLocalData();
        }
      } finally {
        resumeDeviceIdentity();
      }
      router.dismissAll();
      router.navigate("/");
    });

  return {
    account,
    signedIn,
    available,
    googleAvailable: googleSignInAvailable,
    busy: state.status === "running",
    operation: state.status === "running" ? state.operation : undefined,
    error: state.status === "failed" ? state.message : undefined,
    ready,
    deviceFailed: device.status === "failed",
    signInWithApple,
    signInWithGoogle,
    signOut,
    deleteAccount,
  };
}
