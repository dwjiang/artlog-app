import { DocentSection } from "@/components/scan/result/docent-section";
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
  if (!narration?.length && !narrationWriting) return null;
  return (
    <DocentSection
      title="Audio guide transcript"
      docent={narration}
      factSheet={narrationFacts}
      status={narrationWriting ? "writing" : undefined}
      writingLabel="Writing the transcript…"
      waitWhileWriting
      report={{ kind: "transcript", artworkId }}
    />
  );
}
