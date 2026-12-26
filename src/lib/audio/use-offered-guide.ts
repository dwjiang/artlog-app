import { useEffect, useMemo, useState } from "react";

import { useArtworkEnrichment } from "@/lib/use-artwork-enrichment";
import { useServerUnreachable } from "@/lib/use-server-unreachable";

import type { Id } from "../../../convex/_generated/dataModel";
import { offeredGuide, rememberedGuide, rememberGuide } from "./remembered-guide";

/** The guide the server offers for a work or, while it can't be asked, the one it last named if the phone has it. */
export function useOfferedGuide(artworkId: Id<"artworks">) {
  const enrichment = useArtworkEnrichment(artworkId);
  const unreachable = useServerUnreachable();
  const answer = enrichment instanceof Error ? undefined : enrichment;
  const waiting = enrichment === undefined;
  useEffect(() => {
    if (answer !== undefined) rememberGuide(artworkId, offeredGuide(answer));
  }, [artworkId, answer]);
  // The answer follows a reconnect by a few round trips; a guide on offer stays until then, as it may be playing.
  const [cutOff, setCutOff] = useState<Id<"artworks">>();
  if (waiting && unreachable && cutOff !== artworkId) setCutOff(artworkId);
  const offline = waiting && cutOff === artworkId;
  const remembered = useMemo(() => (offline ? rememberedGuide(artworkId) : undefined), [artworkId, offline]);
  return {
    guide: answer ? offeredGuide(answer) : remembered,
    pending: waiting && !remembered,
    thumbnailUrl: answer?.thumbnailUrl,
  };
}
