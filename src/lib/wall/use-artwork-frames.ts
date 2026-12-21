import { useEffect, useMemo } from "react";

import type { SavedWork } from "@/db/schema";
import type { WallFrame } from "@/shared/wall/frames";
import { framesBySave, startingFrame } from "@/shared/wall/starting-frame";

import type { WallDraft } from "./wall-layout";

// Keep the last known finish while another screen loads this owner's wall.
const lastFrames = new Map<string, Map<string, WallFrame>>();

export function useArtworkFrames(owner: string, items: WallDraft["items"] | undefined) {
  const frames = useMemo(() => items && framesBySave(items), [items]);
  useEffect(() => {
    if (frames) lastFrames.set(owner, frames);
  }, [frames, owner]);
  return (work: Pick<SavedWork, "localId" | "savedAt">) =>
    (frames ?? lastFrames.get(owner))?.get(work.localId) ?? startingFrame(work.savedAt);
}
