import { eq } from "drizzle-orm";

import { db } from "@/db/client";
import { readSetting, writeSetting } from "@/db/repos/settings";
import { settings } from "@/db/schema";
import { reportError } from "@/lib/observability";
import type { ArtworkEnrichment } from "@/lib/use-artwork-enrichment";

import type { ListeningWork } from "./narration";
import { cachedNarrationUri } from "./narration-renderer";

export type OfferedGuide = Pick<ListeningWork, "facts" | "researchUpdatedAt" | "opening" | "renderId">;

const guideKey = (artworkId: ListeningWork["artworkId"]) => `audioGuide:${artworkId}`;

/** The guide a work can be played with; undefined when the server has none for it. */
export function offeredGuide(answer: ArtworkEnrichment): OfferedGuide | undefined {
  if (!answer?.narrationAvailable) return undefined;
  return {
    facts: answer.narrationFacts ?? [],
    researchUpdatedAt: answer.narrationResearchUpdatedAt,
    opening: answer.narrationOpening,
    renderId: answer.narrationRenderId,
  };
}

/**
 * Keeps the server's latest word on a work's guide for a start without a connection. A guide it no longer names was
 * withdrawn or replaced, so the one on the phone is not offered again. Never throws: only that later start needs it.
 */
export function rememberGuide(artworkId: ListeningWork["artworkId"], guide: OfferedGuide | undefined): void {
  const key = guideKey(artworkId);
  const value = guide?.renderId ? JSON.stringify(guide) : undefined;
  try {
    if (readSetting(key) === value) return;
    if (value) writeSetting(key, value);
    else db.delete(settings).where(eq(settings.key, key)).run();
  } catch (error) {
    reportError(error, "narration.remember_guide");
  }
}

/** The guide the server last named for a work, if its audio and script are on the phone. */
export function rememberedGuide(artworkId: ListeningWork["artworkId"]): OfferedGuide | undefined {
  try {
    const value = readSetting(guideKey(artworkId));
    const guide = value ? (JSON.parse(value) as OfferedGuide) : undefined;
    return guide?.renderId && cachedNarrationUri(guide.renderId) ? guide : undefined;
  } catch (error) {
    reportError(error, "narration.remembered_guide");
    return undefined;
  }
}
