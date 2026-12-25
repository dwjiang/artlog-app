import type { Id } from "../../convex/_generated/dataModel";
import {
  type AlternateCrop,
  type ContentBounds,
  MAX_CANDIDATES,
  mergeCropScores,
  pipelineSteps,
  selectCropCandidates,
} from "../../convex/lib/identifyPipeline";
import model from "../model/model-version.json";
import { decodeOrbFeatures } from "../orb/features";
import type { MuseumEntry, OfflineResult, RankedEntry } from "./types";

type ResultCandidate = NonNullable<OfflineResult["best"]>;

export function similarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return -1;
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    // Not `** 2`: Hermes makes that a function call, which costs more than the rest of this loop.
    dot += x * y;
    aa += x * x;
    bb += y * y;
  }
  return aa && bb ? dot / Math.sqrt(aa * bb) : -1;
}
/** Scores each entry by the closest of the scan's crops, whose vectors these are. */
export function rankEntries<T extends RankedEntry>(vectors: number[][], entries: T[], previous: T[] = []): T[] {
  const matches = new Map(previous.map((entry) => [entry.candidate.object._id, entry]));
  for (const entry of entries) {
    const scores = vectors.map((vector) =>
      Math.max(...entry.vectors.map((reference) => similarity(vector, reference))),
    );
    const id = entry.candidate.object._id;
    const current = matches.get(id);
    const ranked = mergeCropScores(scores, current?.candidate.cropScores);
    const best = current && current.candidate.similarity >= ranked.similarity ? current : entry;
    matches.set(id, { ...best, vectors: [], candidate: { ...best.candidate, ...ranked } });
  }
  return selectCropCandidates([...matches.values()], MAX_CANDIDATES, (entry) => entry.candidate);
}
/** `pause` runs between feature comparisons. Back to back, those of one scan can hold the JS thread for a second. */
export async function recognizeEntries(
  payload: {
    modelVersion: string;
    contentBounds?: ContentBounds;
    descriptors: ArrayBuffer;
    keypoints: ArrayBuffer;
    alternates?: { descriptors: ArrayBuffer; keypoints: ArrayBuffer; square: number[][] }[];
    venueId?: Id<"museums">;
  },
  entries: MuseumEntry[],
  pause?: () => Promise<void>,
): Promise<OfflineResult | undefined> {
  if (payload.modelVersion !== model.modelVersion || entries.length === 0) return;
  const steps = pipelineSteps({
    contentBounds: payload.contentBounds,
    query: decodeOrbFeatures(payload.descriptors, payload.keypoints),
    alternates: payload.alternates?.map(({ descriptors, keypoints, square }): AlternateCrop => ({
      features: decodeOrbFeatures(descriptors, keypoints),
      square: square.map(([x, y]) => [x, y]),
    })),
    candidates: entries.map((entry) => entry.candidate),
    venueId: payload.venueId,
    capturedAt: Date.now(),
    inputSize: model.inputSize,
  });
  let step = steps.next();
  while (!step.done) {
    await pause?.();
    step = steps.next();
  }
  const { decision } = step.value;
  if (decision.outcome !== "confident" || !decision.best) return;
  const display = ({ candidate, probability }: NonNullable<typeof decision.best>): ResultCandidate => ({
    objectId: candidate.object._id,
    artworkId: candidate.artwork._id,
    probability,
    identityStatus: candidate.object.identityStatus,
    rightsStatus: candidate.artwork.rightsStatus,
    title: candidate.artwork.title,
    artist: candidate.artwork.artist,
    date: candidate.artwork.date,
    medium: candidate.object.medium,
    institution: candidate.institution,
    gallery: candidate.placement?.venueId === payload.venueId ? candidate.placement?.gallery : undefined,
  });
  const { artwork } = decision.best.candidate;
  return {
    outcome: "confident",
    best: display(decision.best),
    runnerUps: decision.runnerUps.map(display),
    calibratorVersion: decision.calibratorVersion,
    docent: artwork.docent,
    factSheet: artwork.factSheet,
  };
}
