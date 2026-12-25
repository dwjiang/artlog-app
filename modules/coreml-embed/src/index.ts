import { optionalNativeModule } from "../../optional-native-module";

export type WarmUpResult = {
  loadMs: number;
  predictMs: number;
  alreadyLoaded: boolean;
};

export type CoremlEmbed = {
  /** `null` when the model asset was not bundled: run `git lfs pull` before building. */
  readonly modelVersion: string | null;
  readonly inputSize: number | null;
  readonly embeddingDim: number | null;
  readonly weightsSha256: string | null;
  /** Loads the model if needed, without a prediction. If it hangs inside Core ML, `embed` can hang as well. */
  loadAhead(): Promise<void>;
  /** Loads the model if needed and runs one prediction on a black image. */
  warmUp(): Promise<WarmUpResult>;
  /** Embeds an upright `inputSize`×`inputSize` crop file (a path, not a URI); L2-normalized. */
  embed(path: string): Promise<number[]>;
};

const lookUp = optionalNativeModule<CoremlEmbed>("CoremlEmbed");

export function getCoremlEmbed(): CoremlEmbed {
  const instance = lookUp();
  if (!instance) {
    throw new Error("The CoremlEmbed native module is unavailable; rebuild the dev client");
  }
  return instance;
}
