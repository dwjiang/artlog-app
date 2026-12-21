import { pickBySeed } from "../pick-by-seed";
import type { WallFrame } from "./frames";

// Finishes plain enough for any artwork; the ornate ones stay a choice made on the wall.
export const STARTING_FRAMES = ["oak", "walnut", "black", "white", "gilt"] as const satisfies readonly WallFrame[];

/**
 * The frame an artwork has until its owner picks another. Its capture time chooses it, because a scan and the work
 * saved from it share that time on every device, so both show the same frame.
 */
export function startingFrame(capturedAt: number): WallFrame {
  return pickBySeed(String(capturedAt), STARTING_FRAMES);
}

type Placement = { saveLocalId: string; layout: { layer: number; frame: WallFrame } };

export function framesBySave(items: readonly Placement[]) {
  // The lowest layer represents a work hung more than once, regardless of placement or query order.
  const frames = new Map<string, WallFrame>();
  for (const { saveLocalId, layout } of [...items].sort((a, b) => b.layout.layer - a.layout.layer)) {
    frames.set(saveLocalId, layout.frame);
  }
  return frames;
}
