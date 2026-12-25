import { requireNativeModule } from "expo";

export type WarmUpResult = {
  loadMs: number;
  predictMs: number;
};

export type CoremlEmbed = {
  /** `null` when the model asset was not bundled: run `git lfs pull` before building. */
  readonly modelVersion: string | null;
  /** Loads the model if needed and runs one prediction on a black image. */
  warmUp(): Promise<WarmUpResult>;
  /** Embeds an upright `inputSize`×`inputSize` crop file (a path, not a URI); L2-normalized. */
  embed(path: string): Promise<number[]>;
};

export function getCoremlEmbed(): CoremlEmbed {
  return requireNativeModule<CoremlEmbed>("CoremlEmbed");
}
