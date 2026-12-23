import { embedder } from "@/lib/embed/embedder";
import { filePath } from "@/lib/file-uri";
import { recognizeOfflineCapture } from "@/lib/museum-downloads/recognize-capture";
import { reportError } from "@/lib/observability";
import { captureStore } from "@/lib/queue/queue";
import model from "@/shared/model/model-version.json";

import { getVisionRect } from "../../../modules/vision-rect/src";
import { orb } from "./features";
import { cropQuads, toCorners, toQuad, turnQuad } from "./rectangle";
import type { CaptureDependencies, CaptureOptions, PreparedPainting, Quad, Warper } from "./stages";
import { triage } from "./triage";

export const warper: Warper = {
  async warpCandidates(photoUri, quad, size, turns = 0, view) {
    const visionRect = getVisionRect();
    const path = filePath(photoUri);
    const still = await visionRect.detectStill(path, turns);
    const quads = cropQuads(quad, still, view);
    const [likeliest, ...alternatives] = quads.candidates;
    if (__DEV__) {
      console.debug("Still analysis", {
        still: `${still.width}×${still.height}`,
        subjects: still.subjects.map(
          (subject) => `${(subject.area * 100).toFixed(1)}% fill ${subject.quadFill.toFixed(3)}`,
        ),
        rectangles: still.rectangles.length,
        subjectNote: still.subjectNote,
        guided: quad !== null,
        crops: quads.candidates.map((corners) => corners.map(([x, y]) => `${x.toFixed(3)},${y.toFixed(3)}`).join(" ")),
      });
    }
    if (!likeliest) return { candidates: [] };
    const warp = async (corners: Quad): Promise<PreparedPainting> => {
      const result = await visionRect.warpAndLetterbox(path, toCorners(turnQuad(corners, turns)), size);
      return {
        cropUri: `file://${result.cropPath}`,
        corners: toQuad(result.usedQuad),
        photoSize:
          turns % 2 ? { width: still.height, height: still.width } : { width: still.width, height: still.height },
        contentBounds: result.contentBounds,
        cropSize: size,
      };
    };
    const warpAlternative = async (corners: Quad): Promise<PreparedPainting | undefined> => {
      try {
        return await warp(corners);
      } catch (error) {
        reportError(error, "capture.warp_alternative", { level: "warning" });
        return undefined;
      }
    };
    const candidates = [await warp(likeliest)];
    for (const corners of alternatives) {
      const alternative = await warpAlternative(corners);
      if (alternative) candidates.push(alternative);
    }
    return { candidates, wholeFrame: quads.wholeFrame && (await warpAlternative(quads.wholeFrame)) };
  },
};

export const captureOptions: CaptureOptions = {
  inputSize: model.inputSize,
  modelVersion: model.modelVersion,
};

export const defaultStages: Pick<
  CaptureDependencies,
  "warper" | "triage" | "embedder" | "orb" | "store" | "recognizeOffline"
> = {
  warper,
  triage,
  embedder,
  orb,
  store: captureStore,
  recognizeOffline: recognizeOfflineCapture,
};
