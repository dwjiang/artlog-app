import { useState } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";

import { ArtworkFrame, PhotoButton } from "@/components/artwork/artwork-frame";
import { MotionPressable } from "@/components/motion-pressable";
import { PhotoViewer } from "@/components/photo-viewer";
import { ThemedText } from "@/components/themed-text";
import { Spacing } from "@/constants/theme";
import { reportError } from "@/lib/observability";
import type { ResultKind } from "@/lib/result/state";
import type { WallFrame } from "@/shared/wall/frames";

import type { ConfirmedSource } from "../../../../convex/lib/validators";
import { ConfidenceChip } from "./confidence-chip";

export type CardHeaderProps = {
  /** The user's unpadded artwork preview. */
  cropUri?: string;
  artworkTitle?: string;
  frame?: WallFrame;
  loading?: boolean;
  kind: ResultKind;
  probability?: number;
  source?: ConfirmedSource;
  /** The owner chose the named work from the other matches. */
  picked?: boolean;
  onNotRight?: () => void;
  /** Reopens the owner's confirmed details; replaces "Not right?" on a confirmed card. */
  onEditDetails?: () => void;
};

export function CardHeader({
  cropUri,
  artworkTitle,
  frame,
  loading = false,
  kind,
  probability,
  source,
  picked = false,
  onNotRight,
  onEditDetails,
}: CardHeaderProps) {
  const correction = onEditDetails
    ? { label: "Edit details", onPress: onEditDetails }
    : onNotRight && { label: "Not right?", onPress: onNotRight };
  const { fontScale } = useWindowDimensions();
  const [viewing, setViewing] = useState(false);
  const [failedUri, setFailedUri] = useState<string>();
  const viewable = !!cropUri && failedUri !== cropUri;
  return (
    <View style={styles.header}>
      <ArtworkFrame
        uri={cropUri}
        frame={frame}
        loading={loading}
        cachePolicy="memory"
        accessibilityLabel="Your photo of this painting"
        unavailableTitle={artworkTitle}
        wrapPhoto={(picture) => (
          <PhotoButton accessibilityLabel="View photo" onPress={() => setViewing(true)}>
            {picture}
          </PhotoButton>
        )}
        onError={(message) => {
          setFailedUri(cropUri);
          reportError(new Error(message ?? "Painting preview unavailable"), "result.load_preview", {
            level: "warning",
          });
        }}
      />
      {viewable && (
        <PhotoViewer
          visible={viewing}
          uri={cropUri}
          label="Your photo of this painting"
          onClose={() => setViewing(false)}
        />
      )}
      {kind !== "loading" && (
        <View style={[styles.status, fontScale > 1.4 && styles.stackedStatus]}>
          <ConfidenceChip kind={kind} probability={probability} source={source} picked={picked} />
          {correction && (
            // The row is as tall as the chip, which outgrows the link, so hiding the link during a save doesn't
            // shift the card; the slop restores a 44-pt target.
            <MotionPressable accessibilityRole="button" onPress={correction.onPress} hitSlop={CORRECTION_SLOP}>
              <ThemedText variant="secondary" themeColor="accent">
                {correction.label}
              </ThemedText>
            </MotionPressable>
          )}
        </View>
      )}
    </View>
  );
}

const CORRECTION_SLOP = { top: 12, bottom: 12, left: 8, right: 8 };

const styles = StyleSheet.create({
  header: { gap: Spacing.three, paddingHorizontal: Spacing.two },
  status: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  stackedStatus: { flexDirection: "column", alignItems: "flex-start" },
});
