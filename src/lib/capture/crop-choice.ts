import { removeFileIfExists } from "@/lib/files/remove-file";
import { isTransientError } from "@/lib/network-error";
import { reportError } from "@/lib/observability";
import { TimeoutError, withTimeout } from "@/lib/with-timeout";

import { roundVector } from "./features";
import { squareInCrop } from "./snap-crop";
import type { AlternateCrop, CropRanker, Embedder, OrbExtractor, PreparedCrops, PreparedPainting } from "./stages";

/** How long ranking may hold up a scan before the likeliest boundary is identified instead. */
export const RANK_TIMEOUT_MS = 3000;

type Timed = <T>(stage: "embed" | "rank" | "alternates", task: () => Promise<T>) => Promise<T>;
type FeatureStages = { embedder: Embedder; orb: OrbExtractor };

/**
 * Embeds every candidate crop and keeps the one `rank` picks, else the first. The other crops and the whole frame
 * become alternates, which the search tries too, and their files are deleted.
 * Ranking waits for `ready`, such as the lookup of the venue it ranks at, outside its timeout.
 */
export async function chooseCrop(
  { candidates, wholeFrame }: PreparedCrops,
  stages: FeatureStages,
  rank: CropRanker | undefined,
  { timed = (_stage, task) => task(), ready }: { timed?: Timed; ready?: Promise<unknown> } = {},
): Promise<{ painting: PreparedPainting; vector: number[]; alternates: AlternateCrop[] }> {
  let chosen = 0;
  try {
    const vectors = await timed("embed", async () => {
      const embedded: number[][] = [];
      // Without ranking the other embeddings are optional, so extract them with their ORB features below.
      for (const candidate of rank ? candidates : [candidates[0]]) {
        embedded.push(roundVector(await stages.embedder.embed(candidate.cropUri)));
      }
      return embedded;
    });
    if (rank && vectors.length > 1) {
      await ready;
      chosen = await timed("rank", () => rankOrFirst(rank, vectors));
      if (__DEV__) console.debug("Crop choice", { candidates: vectors.length, chosen });
    }
    const painting = candidates[chosen];
    const others: { crop: PreparedPainting; vector?: number[] }[] = candidates
      .map((crop, index) => ({ crop, vector: vectors[index] }))
      .filter(({ crop }) => crop !== painting);
    if (wholeFrame) others.push({ crop: wholeFrame });
    const alternates =
      others.length > 0 ? await timed("alternates", () => extractAlternates(painting, others, stages)) : [];
    return { painting, vector: vectors[chosen], alternates };
  } finally {
    for (const crop of [...candidates, wholeFrame]) {
      if (crop && crop !== candidates[chosen]) removeFileIfExists(crop.cropUri);
    }
  }
}

/** An alternate only widens the search, so one that fails is left out rather than failing the scan. */
async function extractAlternates(
  painting: PreparedPainting,
  others: { crop: PreparedPainting; vector?: number[] }[],
  { embedder, orb }: FeatureStages,
): Promise<AlternateCrop[]> {
  const alternates: AlternateCrop[] = [];
  for (const { crop, vector } of others) {
    const square = squareInCrop(crop, painting);
    if (!square) continue;
    try {
      const { descriptors, keypoints } = await orb.extract(crop.cropUri);
      alternates.push({
        vector: vector ?? roundVector(await embedder.embed(crop.cropUri)),
        descriptors,
        keypoints,
        square,
      });
    } catch (error) {
      reportError(error, "capture.extract_alternate", { level: "warning" });
    }
  }
  return alternates;
}

async function rankOrFirst(rank: CropRanker, vectors: number[][]): Promise<number> {
  try {
    const index = await withTimeout(rank(vectors), RANK_TIMEOUT_MS, "Crop ranking timed out");
    return Number.isInteger(index) && index >= 0 && index < vectors.length ? index : 0;
  } catch (error) {
    if (!(error instanceof TimeoutError) && !isTransientError(error)) {
      reportError(error, "capture.rank_crops", { level: "warning" });
    }
    return 0;
  }
}
