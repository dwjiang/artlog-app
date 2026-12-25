import * as Device from "expo-device";
import { useEffect } from "react";

import { embedder } from "@/lib/embed/embedder";
import { isFeatureOff } from "@/lib/feature-switch";

/** The preview shows its first frames, and a quick pass over Scan ends, before the load starts. */
export const CAMERA_SETTLE_MS = 500;
/**
 * Phones with 3 or 4 GB load the model with the scan instead, when the camera has stopped, so preparing the model and
 * the live camera do not need memory at once. No iPhone has 5 GB, and iOS reports a little less than is fitted.
 */
const MIN_MEMORY_BYTES = 5e9;

/**
 * Loads the recognition model while the person aims, so the first scan after an install or update waits less for it.
 * Only a running camera starts it, because a load at every launch showed up in startup hang reports. A launch straight
 * into Scan, as from the Live Activity, still starts it early.
 */
export function useModelLoadAhead(cameraRunning: boolean): void {
  useEffect(() => {
    if (!cameraRunning || (Device.totalMemory ?? 0) < MIN_MEMORY_BYTES) return;
    const timer = setTimeout(() => {
      if (!isFeatureOff("modelLoadAhead")) void embedder.loadAhead();
    }, CAMERA_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [cameraRunning]);
}
