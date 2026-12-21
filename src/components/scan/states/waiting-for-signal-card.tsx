import { GalleryButton } from "@/components/collection/gallery-button";
import { ThemedText } from "@/components/themed-text";

import { ScanStatusHeading } from "./scan-status-heading";

export const WAITING_TITLE = "Waiting for signal";
export const WAITING_LINE = "Your scan will resume when you’re online. You can save the photo now or scan its label.";
export const IDENTIFYING_TITLE = "Identifying artwork…";
export const IDENTIFYING_LINE = "Looking for a match. You can save your photo while we finish.";
export const LABEL_NOW = "Point at the label";

export type WaitingForSignalCardProps = {
  status: "queued" | "identifying";
  onLabel: () => void;
};

export function WaitingForSignalCard({ status, onLabel }: WaitingForSignalCardProps) {
  const waiting = status === "queued";
  return (
    <>
      <ScanStatusHeading status={status} title={waiting ? WAITING_TITLE : IDENTIFYING_TITLE} />
      <ThemedText variant="secondary" themeColor="textSecondary">
        {waiting ? WAITING_LINE : IDENTIFYING_LINE}
      </ThemedText>
      <GalleryButton
        label={LABEL_NOW}
        icon="text.viewfinder"
        variant="filled"
        tone="highlight"
        fullWidth
        onPress={onLabel}
      />
    </>
  );
}
