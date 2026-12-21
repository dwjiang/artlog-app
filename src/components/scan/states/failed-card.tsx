import { GalleryButton } from "@/components/collection/gallery-button";
import { ThemedText } from "@/components/themed-text";
import { FAILED_TITLE, failureCopy } from "@/lib/result/failure-copy";

import { ScanStatusHeading } from "./scan-status-heading";

export const RETRY_BUTTON = "Try again";

export type FailedCardProps = {
  error?: string | null;
  onRetry?: () => void;
  retrying?: boolean;
};

export function FailedCard({ error, onRetry, retrying = false }: FailedCardProps) {
  return (
    <>
      <ScanStatusHeading status="failed" title={FAILED_TITLE} />
      <ThemedText variant="secondary" themeColor="textSecondary">
        {failureCopy(error)}
      </ThemedText>
      {onRetry && (
        <ThemedText variant="secondary" themeColor="textSecondary">
          Your photo is still here. Try again or keep it for later.
        </ThemedText>
      )}
      {onRetry && (
        <GalleryButton
          label={RETRY_BUTTON}
          icon="arrow.clockwise"
          busy={retrying}
          busyLabel="Retrying…"
          disabled={retrying}
          variant="filled"
          fullWidth
          onPress={onRetry}
        />
      )}
    </>
  );
}
