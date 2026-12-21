import { GuideTranscript } from "@/components/audio/guide-transcript";
import { DocentSection, type DocentSectionProps } from "@/components/scan/result/docent-section";

import type { Id } from "../../../convex/_generated/dataModel";

export function ArtworkStory({
  artworkId,
  ...description
}: Omit<DocentSectionProps, "title"> & { artworkId?: Id<"artworks"> }) {
  return (
    <>
      <DocentSection title="About this work" {...description} />
      {artworkId && <GuideTranscript artworkId={artworkId} />}
    </>
  );
}
