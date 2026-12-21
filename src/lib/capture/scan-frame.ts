import type { WallFrame } from "@/shared/wall/frames";
import { startingFrame } from "@/shared/wall/starting-frame";

export function scanFrame(capturedAt: number, labelOnly: boolean): WallFrame | undefined {
  return labelOnly ? undefined : startingFrame(capturedAt);
}
