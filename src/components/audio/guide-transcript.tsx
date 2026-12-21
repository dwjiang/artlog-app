import { StyleSheet, View } from "react-native";

import { ParagraphSkeleton } from "@/components/loading-skeleton";
import { DocentSection } from "@/components/scan/result/docent-section";
import { ThemedText } from "@/components/themed-text";
import { GroupedPanel, Spacing } from "@/constants/theme";
import { type ArtworkEnrichment, useArtworkEnrichment } from "@/lib/use-artwork-enrichment";

import type { Id } from "../../../convex/_generated/dataModel";

/** The audio guide's script appears once a listen or a report has it written. */
export function GuideTranscript({ artworkId }: { artworkId: Id<"artworks"> }) {
  const enrichment = useArtworkEnrichment(artworkId);
  if (!enrichment || enrichment instanceof Error) return null;
  return <TranscriptSection artworkId={artworkId} enrichment={enrichment} />;
}

export function TranscriptSection({
  artworkId,
  enrichment,
}: {
  artworkId: Id<"artworks">;
  enrichment: NonNullable<ArtworkEnrichment>;
}) {
  const { narration, narrationFacts, narrationWriting } = enrichment;
  if (narration?.length) {
    return (
      <DocentSection
        title={TRANSCRIPT_TITLE}
        docent={narration}
        factSheet={narrationFacts}
        report={{ kind: "transcript", artworkId }}
      />
    );
  }
  if (!narrationWriting) return null;
  return (
    <View style={styles.writing}>
      <ThemedText variant="section" accessibilityRole="header">
        {TRANSCRIPT_TITLE}
      </ThemedText>
      <ParagraphSkeleton label={TRANSCRIPT_WRITING} />
    </View>
  );
}

const TRANSCRIPT_TITLE = "Audio guide transcript";
const TRANSCRIPT_WRITING = "Writing the transcript…";

const styles = StyleSheet.create({
  writing: { ...GroupedPanel, gap: Spacing.compact },
});
