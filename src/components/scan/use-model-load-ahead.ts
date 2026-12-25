import { useEffect } from "react";

import { embedder } from "@/lib/embed/embedder";

/** The preview shows its first frames, and a quick pass over Scan ends, before the load starts. */
export const CAMERA_SETTLE_MS = 500;

/**
 * Loads the recognition model while the person aims, so the first scan after an install or update does not wait for it.
 * Only a running camera starts it: a load at launch showed up in startup hang reports.
 */
export function useModelLoadAhead(cameraRunning: boolean): void {
  useEffect(() => {
    if (!cameraRunning) return;
    const timer = setTimeout(() => void embedder.loadAhead(), CAMERA_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [cameraRunning]);
}
