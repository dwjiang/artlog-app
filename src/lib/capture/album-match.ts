import type { IdentifyResponse } from "./stages";

export function albumMatch(
  response: Pick<IdentifyResponse, "outcome" | "best">,
  targetObjectId: string,
): "same" | "conflict" | "uncertain" {
  if (response.outcome !== "confident" || !response.best) return "uncertain";
  return response.best.objectId === targetObjectId ? "same" : "conflict";
}
