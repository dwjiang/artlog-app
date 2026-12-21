import { useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet } from "react-native";

import { EmptyActions, EmptyState } from "@/components/empty-state";
import { EmptyScans } from "@/components/empty-state-art";
import { FormSkeleton } from "@/components/loading-skeleton";
import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { ThemedView } from "@/components/themed-view";
import { Spacing } from "@/constants/theme";
import { useLocalOwner } from "@/lib/account/owner-store";
import { formStateFromValues, setFieldValue, type LabelFormState } from "@/lib/label/fields";
import { useLabelCapture } from "@/lib/label/use-label-capture";
import { selectResultCandidates, type ScanResult } from "@/lib/result/state";
import { useScan } from "@/lib/result/use-scan";

import type { Id } from "../../../convex/_generated/dataModel";
import type { LabelFieldName } from "../../../convex/lib/validators";
import { ConfirmDetailsReview } from "./label/confirm-details-review";

export function EnterDetailsScreen({ scanId }: { scanId: Id<"scans"> }) {
  const owner = useLocalOwner();
  // The router reuses this screen for a new scan id; the key drops the previous scan's form.
  return <EnterDetails key={`${owner}:${scanId}`} scanId={scanId} />;
}

/** Starts from details already confirmed, else the work the scan suggested, else blank. */
function initialForm(scan: NonNullable<ScanResult>): LabelFormState {
  if (scan.confirmed) return formStateFromValues(scan.confirmed.fields);
  const { primary } = selectResultCandidates(scan);
  return formStateFromValues(
    primary && { title: primary.title, artist: primary.artist, date: primary.date, medium: primary.medium },
  );
}

function EnterDetails({ scanId }: { scanId: Id<"scans"> }) {
  const router = useRouter();
  const scan = useScan(scanId);
  const capture = useLabelCapture(scanId);
  const [form, setForm] = useState<LabelFormState>();
  const loaded = scan && !(scan instanceof Error) ? scan : undefined;
  if (!form && loaded) setForm(initialForm(loaded));

  if (scan === undefined || !form) {
    const opening = scan === undefined || !!loaded;
    return (
      <ThemedView style={styles.container}>
        <SafeAreaScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={styles.content}
          scrollEnabled={!opening}
          bounces={false}
        >
          {opening ? (
            <FormSkeleton label="Loading the details…" />
          ) : (
            <EmptyState
              inset={false}
              compactTitle
              visual={<EmptyScans />}
              title="This scan isn’t available"
              detail="Go back to the scan and try again."
            >
              <EmptyActions action={{ label: "Back", onPress: () => router.back() }} />
            </EmptyState>
          )}
        </SafeAreaScrollView>
      </ThemedView>
    );
  }
  return (
    <ConfirmDetailsReview
      scanId={scanId}
      sourceKind="manual"
      capture={capture}
      form={form}
      onChange={(name: LabelFieldName, value: string) =>
        setForm((current) => current && setFieldValue(current, name, value))
      }
    />
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: Spacing.content, gap: Spacing.three },
});
