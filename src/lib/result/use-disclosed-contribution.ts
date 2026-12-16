import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";

import type { ContributeInput } from "@/lib/label/contribute";
import { reportError } from "@/lib/observability";

import { chosenSaveContextChanged, type SaveContextCapture } from "./save";

// The notice and the save must use the same decision. A later sync can rule out sharing but cannot opt a private save in.
export function useDisclosedContribution(
  capture: SaveContextCapture | undefined,
  contribution: ContributeInput | undefined,
) {
  const [changed, setChanged] = useState(true);
  const { owner, photoPath, venueId = null, visitLocalId = null, capturedAt } = (contribution && capture) ?? {};
  useFocusEffect(
    useCallback(() => {
      if (owner === undefined || photoPath === undefined || capturedAt === undefined) return;
      let active = true;
      void chosenSaveContextChanged({ owner, photoPath, venueId, visitLocalId, capturedAt }).then(
        (next) => {
          if (active) setChanged(next);
        },
        (error: unknown) => {
          if (active) setChanged(true);
          reportError(error, "result.load_save_context", { level: "warning" });
        },
      );
      return () => {
        active = false;
      };
    }, [owner, photoPath, venueId, visitLocalId, capturedAt]),
  );
  return capture && !changed ? contribution : undefined;
}
