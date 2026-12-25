import type { Embedder } from "@/lib/capture/stages";
import { filePath } from "@/lib/file-uri";
import { reportError } from "@/lib/observability";
import { reportIfStalled } from "@/lib/stall-report";
import model from "@/shared/model/model-version.json";

import { getCoremlEmbed, type CoremlEmbed, type WarmUpResult } from "../../../modules/coreml-embed/src";
import { beginLoadAhead, endLoadAhead } from "./load-ahead-marker";

const LOAD_STALL_MS = 30_000;

export type ModelEmbedder = Embedder & {
  /** Loads the model before a scan needs it, once per launch. Never rejects, and scans do not depend on it. */
  loadAhead(): Promise<void>;
  warmUp(): Promise<WarmUpResult>;
};

/**
 * The capture pipeline's `Embedder` over the native module. The bundled model version is checked
 * against `shared/model/model-version.json` on first use, so a stale asset fails loudly instead of
 * producing vectors the index cannot match.
 */
export function createEmbedder(native: () => CoremlEmbed = getCoremlEmbed): ModelEmbedder {
  let checked: CoremlEmbed | undefined;
  let warming: Promise<WarmUpResult> | undefined;
  let loadingAhead: Promise<void> | undefined;

  function nativeModule(): CoremlEmbed {
    if (checked) return checked;
    const candidate = native();
    if (candidate.modelVersion === null) {
      throw new Error("The CoreML model asset is missing from this build; run `git lfs pull` and rebuild");
    }
    if (candidate.modelVersion !== model.modelVersion) {
      throw new Error(
        `Embedding model version mismatch: bundled "${candidate.modelVersion}", expected "${model.modelVersion}"`,
      );
    }
    checked = candidate;
    return candidate;
  }

  async function loadAheadOnce() {
    try {
      const coreml = nativeModule();
      if (!beginLoadAhead()) return;
      try {
        await reportIfStalled(coreml.loadAhead(), "embedding.load_ahead_stalled", LOAD_STALL_MS);
      } finally {
        endLoadAhead();
      }
    } catch (error) {
      reportError(error, "embedding.load_ahead", { level: "warning" });
    }
  }

  return {
    get modelVersion() {
      nativeModule();
      return model.modelVersion;
    },
    loadAhead() {
      loadingAhead ??= loadAheadOnce();
      return loadingAhead;
    },
    warmUp() {
      warming ??= Promise.resolve()
        .then(() => nativeModule().warmUp())
        .catch((error: unknown) => {
          warming = undefined;
          throw error;
        });
      return warming;
    },
    async embed(cropUri) {
      const values = await nativeModule().embed(filePath(cropUri));
      if (values.length !== model.embeddingDim) {
        throw new Error(`The embedding has ${values.length} values, expected ${model.embeddingDim}`);
      }
      return Float32Array.from(values);
    },
  };
}

export const embedder = createEmbedder();
