import { useState, type ReactNode } from "react";
import { Linking, StyleSheet, View } from "react-native";
import { useCameraPermission } from "react-native-vision-camera";

import { ActionStack } from "@/components/action-stack";
import { GalleryButton } from "@/components/collection/gallery-button";
import { EmptyState, EmptySymbol } from "@/components/empty-state";
import { LoadingRing } from "@/components/loading-ring";
import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { PanelLayout, Spacing } from "@/constants/theme";
import { reportError } from "@/lib/observability";
import { showErrorToast } from "@/lib/ui/toast";

const cameraDetails = {
  artwork: {
    request: "Point your camera at an artwork to learn more and keep it in your collection.",
    denied: "Allow camera access in Settings, or choose a photo from your library.",
  },
  label: {
    request: "Point your camera at the museum label to read the artwork details.",
    denied: "To read the museum label, allow camera access in Settings or choose a label photo from your library.",
  },
};

export function CameraPermission({
  children,
  subject = "artwork",
  onImport,
  importDisabled,
  importBusy = false,
  importBusyLabel = "Importing…",
  fallback,
  compact = false,
  loading = false,
  topControls,
  topInset = 0,
  bottomInset = 0,
}: {
  children: ReactNode;
  subject?: keyof typeof cameraDetails;
  onImport?: () => void;
  importDisabled?: boolean;
  importBusy?: boolean;
  importBusyLabel?: string;
  fallback?: ReactNode;
  compact?: boolean;
  loading?: boolean;
  topControls?: (light: boolean) => ReactNode;
  topInset?: number;
  bottomInset?: number;
}) {
  const { hasPermission, canRequestPermission, requestPermission } = useCameraPermission();
  const [busy, setBusy] = useState(false);
  async function openPermissions() {
    if (busy) return;
    setBusy(true);
    try {
      await (canRequestPermission ? requestPermission() : Linking.openSettings());
    } catch (error) {
      reportError(error, "camera.request_permission");
      showErrorToast("Couldn’t open camera permissions.", () => void openPermissions());
    } finally {
      setBusy(false);
    }
  }
  const importAction = onImport && (
    <GalleryButton
      label="Import a photo"
      fullWidth
      variant={compact ? "filled" : "text"}
      tone={compact ? "highlight" : "accent"}
      icon={compact ? "photo" : undefined}
      disabled={importDisabled}
      busy={importBusy}
      busyLabel={importBusyLabel}
      onPress={onImport}
    />
  );
  const controls = topControls?.(!hasPermission);
  if (hasPermission) {
    return (
      <>
        {children}
        {compact && importAction}
        {loading && (
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            <LoadingRing accessibilityLabel="Starting camera…" style={{ flex: 1 }} />
          </View>
        )}
        {controls}
      </>
    );
  }
  if (fallback) {
    return (
      <>
        {fallback}
        {controls}
      </>
    );
  }
  const invitation = (
    <EmptyState
      compact
      visual={<EmptySymbol name="camera" tone="accent" size={compact ? 76 : 88} />}
      title={canRequestPermission ? "Camera access needed." : "Camera access is off."}
      detail={cameraDetails[subject][canRequestPermission ? "request" : "denied"]}
    >
      <ActionStack textActions={!compact && importAction}>
        <GalleryButton
          label={canRequestPermission ? "Continue" : "Open Settings"}
          variant="filled"
          fullWidth
          busy={busy}
          onPress={() => void openPermissions()}
        />
      </ActionStack>
      {compact && importAction}
    </EmptyState>
  );
  if (compact) return invitation;
  return (
    <>
      <SafeAreaScrollView
        style={{ marginBottom: bottomInset }}
        contentInsetAdjustmentBehavior="automatic"
        alwaysBounceVertical={false}
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: "center",
          ...PanelLayout,
          paddingTop: topInset + Spacing.three,
          paddingBottom: Spacing.content,
        }}
      >
        {invitation}
      </SafeAreaScrollView>
      {controls}
    </>
  );
}
