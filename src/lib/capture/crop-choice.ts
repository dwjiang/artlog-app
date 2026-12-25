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
type Crop = { crop: PreparedPainting; vector?: number[] };
type OrbFeatures = Pick<AlternateCrop, "descriptors" | "keypoints">;
type ReadCrop = { crop: PreparedPainting } & ({ vector: number[]; orb: OrbFeatures } | { error: unknown });

/**
 * Embeds every candidate crop and keeps the one `rank` picks, else the first. The other crops and the whole frame
 * become alternates, which the search tries too, and their files are deleted. A failure deletes every crop's file.
 * The chosen crop's `features` come along when they were read during ranking.
 * Ranking waits for `ready`, such as the lookup of the venue it ranks at, outside its timeout.
 */
export async function chooseCrop(
  { candidates, wholeFrame }: PreparedCrops,
  stages: FeatureStages,
  rank: CropRanker | undefined,
  { timed = (_stage, task) => task(), ready }: { timed?: Timed; ready?: Promise<unknown> } = {},
): Promise<{ painting: PreparedPainting; vector: number[]; features?: OrbFeatures; alternates: AlternateCrop[] }> {
  let chosen = 0;
  let kept: PreparedPainting | undefined;
  try {
    const vectors = await timed("embed", async () => {
      const embedded: number[][] = [];
      // Without ranking the other embeddings are optional, so extract them with their ORB features below.
      for (const candidate of rank ? candidates : [candidates[0]]) {
        embedded.push(roundVector(await stages.embedder.embed(candidate.cropUri)));
      }
      return embedded;
    });
    const crops: Crop[] = candidates.map((crop, index) => ({ crop, vector: vectors[index] }));
    if (wholeFrame) crops.push({ crop: wholeFrame });
    let reading: Promise<ReadCrop[]> | undefined;
    if (rank && vectors.length > 1) {
      // The scan needs the features of every crop, whichever is chosen, so they are read while the server ranks.
      reading = readFeatures(crops, stages);
      await ready;
      chosen = await timed("rank", () => rankOrFirst(rank, vectors));
      if (__DEV__) console.debug("Crop choice", { candidates: vectors.length, chosen });
    }
    const painting = candidates[chosen];
    if (crops.length === 1) {
      kept = painting;
      return { painting, vector: vectors[chosen], alternates: [] };
    }
    const choice = await timed("alternates", async () => {
      const read = await (reading ?? readFeatures(crops.slice(1), stages));
      const own = read.find(({ crop }) => crop === painting);
      return {
        painting,
        vector: vectors[chosen],
        features: own && "orb" in own ? own.orb : undefined,
        alternates: placeAlternates(painting, read),
      };
    });
    kept = painting;
    return choice;
  } finally {
    for (const crop of [...candidates, wholeFrame]) {
      if (crop && crop !== kept) removeFileIfExists(crop.cropUri);
    }
  }
}

/** One crop at a time, so no more than one is decoded at once. Never rejects: what a failure means depends on the choice. */
async function readFeatures(crops: Crop[], { embedder, orb }: FeatureStages): Promise<ReadCrop[]> {
  const read: ReadCrop[] = [];
  for (const { crop, vector } of crops) {
    try {
      const { descriptors, keypoints } = await orb.extract(crop.cropUri);
      read.push({
        crop,
        vector: vector ?? roundVector(await embedder.embed(crop.cropUri)),
        orb: { descriptors, keypoints },
      });
    } catch (error) {
      read.push({ crop, error });
    }
  }
  return read;
}

/** An alternate only widens the search, so one that failed is left out rather than failing the scan. */
function placeAlternates(painting: PreparedPainting, read: ReadCrop[]): AlternateCrop[] {
  return read.flatMap((other) => {
    if (other.crop === painting) return [];
    if ("error" in other) {
      reportError(other.error, "capture.extract_alternate", { level: "warning" });
      return [];
    }
    const square = squareInCrop(other.crop, painting);
    return square ? [{ vector: other.vector, ...other.orb, square }] : [];
  });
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
