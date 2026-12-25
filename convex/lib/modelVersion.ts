import { ConvexError } from "convex/values";

import model from "../../shared/model/model-version.json";
import { env } from "../_generated/server";
import { envList } from "./envList";

export function isSupported(version: string): boolean {
  const allowed: string | undefined = env.SUPPORTED_MODEL_VERSIONS;
  if (allowed === undefined) return version === model.modelVersion;
  return envList(allowed).includes(version);
}

export function validateVector(vector: number[]): void {
  if (vector.length !== model.embeddingDim || !vector.every(Number.isFinite) || !vector.some((value) => value !== 0)) {
    throw new ConvexError({ code: "bad_vector" });
  }
}
