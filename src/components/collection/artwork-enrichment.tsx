import { useMutation } from "convex/react";
import { View } from "react-native";

import { TranscriptSection } from "@/components/audio/guide-transcript";
import { DocentSection } from "@/components/scan/result/docent-section";
import { ThemedText } from "@/components/themed-text";
import { GroupedPanel, Spacing } from "@/constants/theme";
import type { SavedWork } from "@/db/schema";
import { useScan } from "@/lib/result/use-scan";
import { useArtworkEnrichment } from "@/lib/use-artwork-enrichment";
import { useArtworkResearch } from "@/lib/use-artwork-research";

import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";

export function ArtworkEnrichment({ artworkId }: { artworkId: Id<"artworks"> }) {
  const enrichment = useArtworkEnrichment(artworkId);
  const research = useArtworkResearch(artworkId);
  if (!enrichment) return null;
  if (enrichment instanceof Error) {
    return (
      <View style={{ ...GroupedPanel, gap: Spacing.compact }}>
        <ThemedText accessibilityRole="header" variant="section">
          About this work
        </ThemedText>
        <ThemedText themeColor="textSecondary">Details about this work are unavailable right now.</ThemedText>
      </View>
    );
  }

  const { docent, factSheet } = enrichment;
  return (
    <>
      {(!!docent?.length || research.status) && (
        <DocentSection
          title="About this work"
          report={{ kind: "docent", artworkId }}
          docent={docent}
          factSheet={factSheet}
          status={research.status}
          onRetry={research.retry}
          waitWhileWriting
        />
      )}
      <TranscriptSection artworkId={artworkId} enrichment={enrichment} />
    </>
  );
}

/** The private description written for a scan's confirmed details; only the scan's own device can read it. */
export function ScanEnrichment({
  scanId,
  work,
}: {
  scanId: Id<"scans">;
  work: Pick<SavedWork, "title" | "artist" | "date">;
}) {
  const scan = useScan(scanId);
  const retry = useMutation(api.docent.retry);
  if (!scan || scan instanceof Error || !scan.confirmed) return null;
  const confirmed = scan.confirmed.fields;
  if (
    (["title", "artist", "date"] as const).some(
      (field) => (work[field]?.trim() ?? "") !== (confirmed[field]?.trim() ?? ""),
    )
  ) {
    return null;
  }
  const status = scan.docentStatus === "writing" || scan.docentStatus === "failed" ? scan.docentStatus : undefined;
  if (!scan.docent?.length && !status) return null;
  return (
    <DocentSection
      title="About this work"
      report={{ kind: "scanDocent", scanId }}
      docent={scan.docent}
      factSheet={scan.factSheet}
      status={status}
      onRetry={() => retry({ scanId })}
      waitWhileWriting
    />
  );
}
