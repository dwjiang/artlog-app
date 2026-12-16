import { useNetworkState } from "expo-network";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import { LoadingRing } from "@/components/loading-ring";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, Spacing } from "@/constants/theme";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import type { useAccount } from "@/lib/account/use-account";
import { isOffline } from "@/lib/network-state";
import { reportError } from "@/lib/observability";
import { ACCOUNT_UPDATE_FAILED } from "@/shared/social/errors";

import { LegalNotice } from "./legal-notice";
import { ProviderSignInButton, SIGN_IN_BUTTON_HEIGHT } from "./provider-sign-in-button";

type SignInState = Pick<
  ReturnType<typeof useAccount>,
  "available" | "googleAvailable" | "busy" | "error" | "ready" | "deviceFailed" | "signInWithApple" | "signInWithGoogle"
>;

type Provider = "apple" | "google";
// Busy spans a sign-in and the linked journal's hand-off, which has no provider when the sheet opened already linked.
type Status =
  | { kind: "offline" }
  | { kind: "connecting" }
  | { kind: "failed" }
  | { kind: "ready" }
  | { kind: "busy"; provider?: Provider };

// Nothing reports a journal hand-off that never comes, so a wait this long fails like any other sign-in.
const HAND_OFF_LIMIT_MS = 20_000;

export function SignInActions({
  state,
  waitingForJournal = false,
  cornerRadius,
}: {
  state: SignInState;
  waitingForJournal?: boolean;
  cornerRadius?: number;
}) {
  const offline = isOffline(useNetworkState());
  const [buttonHeight, setButtonHeight] = useState(SIGN_IN_BUTTON_HEIGHT);
  const [provider, setProvider] = useState<Provider>();
  const handingOff = waitingForJournal && !state.busy;
  const handOffStalled = useDebouncedValue(handingOff, HAND_OFF_LIMIT_MS, false) && handingOff;
  useEffect(() => {
    if (handOffStalled && !offline) {
      reportError(new Error("Journal hand-off timed out"), "auth.journal_hand_off", { level: "warning" });
    }
  }, [handOffStalled, offline]);
  const status: Status = handOffStalled
    ? { kind: "failed" }
    : state.busy || waitingForJournal
      ? { kind: "busy", provider }
      : // Offline, the device never becomes ready, so say so instead of spinning until the sheet is dismissed.
        offline
        ? { kind: "offline" }
        : state.ready
          ? { kind: "ready" }
          : state.deviceFailed
            ? { kind: "failed" }
            : { kind: "connecting" };
  const error = state.error ?? (status.kind === "failed" ? ACCOUNT_UPDATE_FAILED : undefined);
  const signingIn = status.kind === "busy" ? status.provider : undefined;
  const disabled = status.kind !== "ready";
  const googleDisabled = disabled || !state.googleAvailable;
  return (
    <View style={styles.root}>
      {state.available ? (
        <ProviderSignInButton
          provider="apple"
          disabled={disabled}
          busy={signingIn === "apple"}
          minHeight={buttonHeight}
          cornerRadius={cornerRadius}
          onPress={() => {
            setProvider("apple");
            void state.signInWithApple();
          }}
        />
      ) : state.ready ? (
        <Text style={styles.footnote}>Apple sign-in is unavailable on this device.</Text>
      ) : null}
      {/* Google has the longer label; its wrapped height keeps both buttons aligned. */}
      <View onLayout={({ nativeEvent }) => setButtonHeight(Math.max(SIGN_IN_BUTTON_HEIGHT, nativeEvent.layout.height))}>
        <ProviderSignInButton
          provider="google"
          disabled={googleDisabled}
          busy={signingIn === "google"}
          cornerRadius={cornerRadius}
          onPress={() => {
            setProvider("google");
            void state.signInWithGoogle();
          }}
        />
      </View>
      {status.kind === "offline" ? (
        <Text style={styles.footnote}>Connect to the internet to sign in.</Text>
      ) : status.kind === "connecting" || (status.kind === "busy" && !status.provider) ? (
        <View style={styles.progress}>
          <LoadingRing accessibilityLabel="Connecting to your account" />
        </View>
      ) : null}
      {error && (
        <Text selectable accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      )}
      <LegalNotice />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: Spacing.two, width: "100%" },
  progress: { minHeight: 50, alignItems: "center", justifyContent: "center" },
  footnote: {
    fontSize: 13,
    lineHeight: 18,
    color: Gallery.muted,
    textAlign: "center",
  },
  error: { fontSize: 14, lineHeight: 20, color: Gallery.destructive },
});
